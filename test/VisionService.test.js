/**
 * Tests for VisionService.
 * Covers server lifecycle, analyzeImage, shutdown, and availability checks.
 */

const fs = require('fs');
const path = require('path');
const { EventEmitter } = require('events');

jest.mock('electron', () => ({
  app: { getPath: jest.fn(() => '/mock/userData') }
}));

jest.mock('../src/shared/logger', () => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  };
  return {
    createLogger: () => logger,
    __mockLogger: logger
  };
});

jest.mock('../src/shared/singletonFactory', () => ({
  createSingletonHelpers: () => ({
    getInstance: jest.fn(),
    createInstance: jest.fn(),
    registerWithContainer: jest.fn(),
    resetInstance: jest.fn()
  })
}));

jest.mock('../src/shared/performanceConstants', () => ({
  TIMEOUTS: { AI_ANALYSIS_LONG: 300000, HEALTH_CHECK: 5000 }
}));

jest.mock('../src/main/utils/runtimePaths', () => ({
  resolveRuntimePath: jest.fn(() => '/mock/bundled/llama-server')
}));

jest.mock('../src/shared/platformUtils', () => ({
  getNvidiaSmiCommand: jest.fn(() => 'nvidia-smi.exe')
}));

// Mock child_process (VisionService uses async exec/execFile for GPU detection)
jest.mock('child_process', () => {
  const mockExecFile = jest.fn((cmd, args, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback === 'function') callback(null, { toString: () => '' }, '');
  });
  const mockExec = jest.fn((cmd, opts, cb) => {
    const callback = typeof opts === 'function' ? opts : cb;
    if (typeof callback === 'function') callback(null, '', '');
  });
  return {
    spawn: jest.fn(),
    execSync: jest.fn(),
    execFileSync: jest.fn(),
    execFile: mockExecFile,
    exec: mockExec
  };
});

// On macOS the real ModelMemoryManager reads available memory through a
// background `sysctl` spawn, which the spawn mock above would count as the
// vision runtime starting. Read os.freemem() on every platform instead.
jest.mock('../src/main/utils/systemMemory', () => ({
  getAvailableMemoryBytes: jest.fn(async () => require('os').freemem()),
  peekAvailableMemoryBytes: jest.fn(() => require('os').freemem())
}));

// Mock adm-zip and tar (not needed in unit tests)
jest.mock('adm-zip', () => jest.fn());
jest.mock('tar', () => ({ extract: jest.fn() }));
jest.mock('../src/main/services/visionRuntimeIntegrity', () => ({
  verifyExtractedRuntime: jest.fn(async () => ({ ok: true }))
}));

const {
  VisionService,
  _resetRuntimeCache,
  _getAssetConfig,
  _pinnedSha256,
  _createUtf8ChunkDecoder,
  _detectBase64Mime,
  _detectMimeFromPath
} = require('../src/main/services/VisionService');
const { getInstance: getGPUMonitor } = require('../src/main/services/GPUMonitor');
const { execFile } = require('child_process');
const { __mockLogger } = require('../src/shared/logger');

describe('VisionService', () => {
  let service;

  beforeEach(() => {
    jest.restoreAllMocks();
    jest.clearAllMocks();
    _resetRuntimeCache();
    // VisionService shares the process-wide GPUMonitor singleton, which caches
    // its first detection; clear it so each test's child_process mock is
    // probed afresh. The singleton also records process.platform when it is
    // constructed, i.e. the real platform of the machine running the suite;
    // tests here redefine process.platform per case, so make the shared
    // instance follow it like the per-call monitor it replaced.
    const sharedGpuMonitor = getGPUMonitor();
    sharedGpuMonitor._gpuInfo = null;
    Object.defineProperty(sharedGpuMonitor, '_platform', {
      configurable: true,
      get: () => process.platform
    });
    service = new VisionService();
  });

  describe('constructor', () => {
    test('initializes with null state', () => {
      expect(service._process).toBeNull();
      expect(service._port).toBeNull();
      expect(service._binaryPath).toBeNull();
      expect(service._activeConfig).toBeNull();
    });

    test('starts not ready', () => {
      expect(service._isReady).toBe(false);
    });
  });

  describe('_buildServerArgs', () => {
    test('includes --api-key when a session key is provided', () => {
      const args = service._buildServerArgs({ modelPath: '/models/vision.gguf' }, 12345, 'secret');
      expect(args).toContain('--api-key');
      expect(args[args.indexOf('--api-key') + 1]).toBe('secret');
      expect(args).toContain('127.0.0.1');
    });

    test('disables the host-RAM prompt cache', () => {
      // llama-server defaults --cache-ram to 8192 MiB. Every image prompt is
      // unique, so the cache never hits and only grows the process by ~8 GB.
      const args = service._buildServerArgs({ modelPath: '/models/vision.gguf' }, 12345, 'secret');
      expect(args).toContain('--cache-ram');
      expect(args[args.indexOf('--cache-ram') + 1]).toBe('0');
    });
  });

  describe('_isReady lifecycle', () => {
    function createFakeChild() {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = jest.fn();
      child.pid = 4242;
      return child;
    }

    test('becomes ready only after the startup health check resolves', async () => {
      const child = createFakeChild();
      const { spawn } = require('child_process');
      spawn.mockReturnValue(child);
      service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');

      let resolveHealth;
      service._waitForHealth = jest.fn(
        () =>
          new Promise((resolve) => {
            resolveHealth = resolve;
          })
      );

      const startPromise = service._startServer({ modelPath: '/m.gguf' });
      // Let the spawn happen and _port get assigned (the pre-fix race window)
      await new Promise((resolve) => setImmediate(resolve));

      expect(service._port).not.toBeNull();
      expect(service._isReady).toBe(false); // mid-startup: port set, NOT ready

      resolveHealth();
      await startPromise;

      expect(service._isReady).toBe(true);

      // Runtime crash clears readiness
      child.emit('exit', 1, null);
      expect(service._isReady).toBe(false);
    });

    test('a spawn error fails the start at once instead of polling a dead port', async () => {
      const child = createFakeChild();
      // A child that failed to spawn has no pid.
      child.pid = undefined;
      const { spawn } = require('child_process');
      spawn.mockReturnValue(child);
      service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
      let healthSignal;
      // Never resolves: without the fix the start waits out the whole
      // startup timeout.
      service._waitForHealth = jest.fn((port, timeoutMs, signal) => {
        healthSignal = signal;
        return new Promise(() => {});
      });

      const startPromise = service._startServer({ modelPath: '/m.gguf' });
      const outcome = Promise.race([
        startPromise.then(
          () => 'started',
          (error) => error
        ),
        new Promise((resolve) => setTimeout(() => resolve('still waiting'), 500))
      ]);
      await new Promise((resolve) => setImmediate(resolve));
      child.emit('error', new Error('spawn /mock/llama-server ENOENT'));

      const result = await outcome;
      expect(result).toBeInstanceOf(Error);
      expect(result.message).toMatch(/Vision runtime failed to start: spawn .* ENOENT/);
      expect(healthSignal.aborted).toBe(true);
      expect(service._process).toBeNull();
      expect(service._isReady).toBe(false);
    });

    test('a stale exit from an old child does not clobber a newer child state', async () => {
      const childA = createFakeChild();
      const { spawn } = require('child_process');
      spawn.mockReturnValue(childA);
      service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
      service._waitForHealth = jest.fn().mockResolvedValue(undefined);

      await service._startServer({ modelPath: '/m.gguf' });
      expect(service._process).toBe(childA);

      // A crash-then-restart has swapped in a newer child. The identity guard
      // must make the OLD child's late exit event a no-op so it can't null out
      // the new child's shared state.
      const childB = createFakeChild();
      service._process = childB;
      service._port = 9999;
      service._isReady = true;

      childA.emit('exit', 1, null);

      expect(service._process).toBe(childB);
      expect(service._port).toBe(9999);
      expect(service._isReady).toBe(true);
    });

    test('shutdown clears readiness', async () => {
      const mockProc = {
        kill: jest.fn(),
        once: jest.fn((event, cb) => {
          if (event === 'exit') cb(0, null);
        }),
        removeListener: jest.fn(),
        removeAllListeners: jest.fn()
      };
      service._process = mockProc;
      service._port = 8080;
      service._isReady = true;

      await service.shutdown();

      expect(service._isReady).toBe(false);
    });
  });

  describe('memory budget registration (ML-01, ML-05)', () => {
    const GiB = 1024 * 1024 * 1024;
    let manager;

    function createFakeChild() {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      // A real runtime exits when it is killed.
      child.kill = jest.fn(() => child.emit('exit', null, 'SIGTERM'));
      child.pid = 4243;
      return child;
    }

    beforeEach(() => {
      manager = {
        registerExternalConsumer: jest.fn(() => true),
        unregisterExternalConsumer: jest.fn(() => true),
        acquireRef: jest.fn(),
        releaseRef: jest.fn()
      };
      service._memoryManagerOverride = manager;
      service.estimateRuntimeMemoryBytes = jest.fn().mockResolvedValue(5 * GiB);
    });

    async function startReadyServer() {
      const child = createFakeChild();
      const { spawn } = require('child_process');
      spawn.mockReturnValue(child);
      service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
      service._waitForHealth = jest.fn().mockResolvedValue(undefined);
      await service._startServer({
        modelPath: '/models/vision.gguf',
        mmprojPath: '/models/mmproj.gguf'
      });
      return child;
    }

    test('registers the running child with the budget once the health check passes', async () => {
      await startReadyServer();

      expect(manager.registerExternalConsumer).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'vision-runtime',
          sizeBytes: 5 * GiB,
          label: 'llama-server:vision.gguf',
          dispose: expect.any(Function)
        })
      );
      expect(service.estimateRuntimeMemoryBytes).toHaveBeenCalledWith(
        expect.objectContaining({
          modelPath: '/models/vision.gguf',
          mmprojPath: '/models/mmproj.gguf'
        })
      );
      expect(service._memoryRegistration).toEqual({ manager, type: 'vision-runtime' });
    });

    test('the memory is reserved from before the spawn until the start is over', async () => {
      const order = [];
      const endReservation = jest.fn(() => order.push('reservation ended'));
      manager.reserveLoad = jest.fn(() => {
        order.push('reserved');
        return endReservation;
      });
      manager.registerExternalConsumer.mockImplementation(() => {
        order.push('registered');
        return true;
      });
      const { spawn } = require('child_process');
      spawn.mockImplementation(() => {
        order.push('spawned');
        return createFakeChild();
      });
      service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
      service._waitForHealth = jest.fn().mockResolvedValue(undefined);

      await service._startServer({ modelPath: '/models/vision.gguf' });

      expect(manager.reserveLoad).toHaveBeenCalledWith('vision-runtime', 5 * GiB);
      expect(order).toEqual(['reserved', 'spawned', 'registered', 'reservation ended']);
    });

    test('memory is not reserved while the runtime binary is found, which can be a download', async () => {
      const order = [];
      manager.reserveLoad = jest.fn(() => {
        order.push('reserved');
        return jest.fn();
      });
      const { spawn } = require('child_process');
      spawn.mockReturnValue(createFakeChild());
      service._ensureBinary = jest.fn(async () => {
        order.push('binary found');
        return '/mock/llama-server';
      });
      service._waitForHealth = jest.fn().mockResolvedValue(undefined);

      await service._startServer({ modelPath: '/models/vision.gguf' });

      expect(order[0]).toBe('binary found');
      expect(order).toContain('reserved');
    });

    test('no binary: the start fails and nothing was reserved', async () => {
      manager.reserveLoad = jest.fn(() => jest.fn());
      service._ensureBinary = jest.fn().mockRejectedValue(new Error('no runtime for this backend'));

      await expect(service._startServer({ modelPath: '/models/vision.gguf' })).rejects.toThrow(
        'no runtime for this backend'
      );

      expect(manager.reserveLoad).not.toHaveBeenCalled();
    });

    test('a start that fails gives the reservation back', async () => {
      const endReservation = jest.fn();
      manager.reserveLoad = jest.fn(() => endReservation);
      const { spawn } = require('child_process');
      spawn.mockReturnValue(createFakeChild());
      service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
      service._waitForHealth = jest.fn().mockRejectedValue(new Error('health check failed'));

      await expect(service._startServer({ modelPath: '/models/vision.gguf' })).rejects.toThrow(
        'health check failed'
      );

      expect(endReservation).toHaveBeenCalledTimes(1);
      expect(manager.registerExternalConsumer).not.toHaveBeenCalled();
    });

    test('a manager without reservations still starts the runtime', async () => {
      await startReadyServer();
      expect(service._isReady).toBe(true);
    });

    describe('a model load that began after the caller checked for room', () => {
      // The caller frees memory, then the runtime binary is looked up, then
      // the memory is reserved. A text model that began to load in between
      // was not seen: the reservation was made without asking, and both
      // loaded onto a GPU with room for one.
      const { ModelMemoryManager } = require('../src/main/services/ModelMemoryManager');

      function realManager() {
        const real = new ModelMemoryManager({ _models: {}, _contexts: {}, _loadModel: jest.fn() });
        jest.spyOn(real, '_refreshMemoryBudget').mockImplementation(() => {});
        real._maxMemoryUsage = 4.8 * GiB;
        service._memoryManagerOverride = real;
        return real;
      }

      function binaryLookupInProgress() {
        let finish;
        // The first lookup is held open; _spawnServer's gets the cached path.
        service._ensureBinary = jest
          .fn()
          .mockResolvedValue('/mock/llama-server')
          .mockImplementationOnce(
            () =>
              new Promise((resolve) => {
                finish = () => resolve('/mock/llama-server');
              })
          );
        return () => finish();
      }

      test('the runtime does not start beside it', async () => {
        const real = realManager();
        const { spawn } = require('child_process');
        const binaryFound = binaryLookupInProgress();

        const starting = service._startServer({ modelPath: '/models/vision.gguf' });
        real.reserveLoad('text', 5.8 * GiB);
        binaryFound();

        await expect(starting).rejects.toMatchObject({
          code: 'MODEL_MEMORY_BUDGET_EXCEEDED',
          message: expect.stringContaining('memory budget exceeded')
        });
        expect(spawn).not.toHaveBeenCalled();
        expect(real.getMemoryStatus().pendingLoads).toEqual(['text']);
      });

      test('with nothing else loading, the runtime reserves its memory and starts', async () => {
        const real = realManager();
        const { spawn } = require('child_process');
        spawn.mockReturnValue(createFakeChild());
        service._waitForHealth = jest.fn().mockResolvedValue(undefined);
        const binaryFound = binaryLookupInProgress();

        const starting = service._startServer({ modelPath: '/models/vision.gguf' });
        binaryFound();
        await starting;

        expect(spawn).toHaveBeenCalledTimes(1);
        expect(real.getMemoryStatus().loadedModels).toEqual(['vision-runtime']);
      });

      test('a restart is not refused over the runtime it replaces', async () => {
        const real = realManager();
        real.registerExternalConsumer({
          type: 'vision-runtime',
          sizeBytes: 5 * GiB,
          dispose: jest.fn()
        });

        const endReservation = await service._reserveRuntimeMemory({ modelPath: '/m.gguf' });

        expect(real.getMemoryStatus().pendingLoads).toEqual(['vision-runtime']);
        endReservation();
      });

      test('an estimate that fails still lets the runtime start', async () => {
        const real = realManager();
        real.reserveLoad('text', 5.8 * GiB);
        service.estimateRuntimeMemoryBytes = jest.fn().mockRejectedValue(new Error('stat failed'));

        await expect(service._reserveRuntimeMemory({ modelPath: '/m.gguf' })).resolves.toEqual(
          expect.any(Function)
        );
      });
    });

    test('a child exit unregisters; shutdown unregisters', async () => {
      const child = await startReadyServer();
      child.emit('exit', 1, null);
      expect(manager.unregisterExternalConsumer).toHaveBeenCalledWith('vision-runtime');
      expect(service._memoryRegistration).toBeNull();

      manager.unregisterExternalConsumer.mockClear();
      await startReadyServer();
      service._process = {
        kill: jest.fn(),
        once: jest.fn((event, cb) => {
          if (event === 'exit') cb(0, null);
        }),
        removeListener: jest.fn(),
        removeAllListeners: jest.fn()
      };
      await service.shutdown();
      expect(manager.unregisterExternalConsumer).toHaveBeenCalledWith('vision-runtime');
      expect(service._memoryRegistration).toBeNull();
    });

    test('eviction by the manager shuts the server down without a second unregister', async () => {
      await startReadyServer();
      const { dispose } = manager.registerExternalConsumer.mock.calls[0][0];
      service.shutdown = jest.fn().mockResolvedValue(undefined);

      await dispose();

      expect(service.shutdown).toHaveBeenCalledTimes(1);
      expect(service._memoryRegistration).toBeNull();
      expect(manager.unregisterExternalConsumer).not.toHaveBeenCalled();
    });

    test('estimateRuntimeMemoryBytes sums model and projector with runtime overhead', async () => {
      const fresh = new VisionService();
      const statSpy = jest.spyOn(fs.promises, 'stat').mockImplementation(async (p) => ({
        size: String(p).includes('mmproj') ? 600 * 1024 * 1024 : 4 * GiB
      }));
      try {
        const bytes = await fresh.estimateRuntimeMemoryBytes({
          modelPath: '/models/vision.gguf',
          mmprojPath: '/models/mmproj.gguf'
        });
        expect(bytes).toBe(Math.ceil((4 * GiB + 600 * 1024 * 1024) * 1.3));
      } finally {
        statSpy.mockRestore();
      }
      const unreadable = jest.spyOn(fs.promises, 'stat').mockRejectedValue(new Error('ENOENT'));
      try {
        expect(await fresh.estimateRuntimeMemoryBytes({ modelPath: '/missing.gguf' })).toBe(
          5 * GiB
        );
      } finally {
        unreadable.mockRestore();
      }
    });

    test('a request in flight pins the registration and is visible to callers', async () => {
      const http = require('http');
      await startReadyServer();
      service._ensureServer = jest.fn().mockResolvedValue(undefined);
      let finishResponse;
      const requestSpy = jest.spyOn(http, 'request').mockImplementation((options, callback) => {
        const req = new EventEmitter();
        req.setTimeout = jest.fn();
        req.write = jest.fn();
        req.destroy = jest.fn();
        req.end = jest.fn(() => {
          const res = new EventEmitter();
          res.statusCode = 200;
          callback(res);
          finishResponse = () => {
            res.emit('data', JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
            res.emit('end');
          };
        });
        return req;
      });

      try {
        expect(service.hasInFlightRequests()).toBe(false);
        const pending = service.analyzeImage({
          imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
          config: { modelPath: '/models/vision.gguf', contextSize: 4096, threads: 4, gpuLayers: -1 }
        });
        await new Promise((resolve) => setImmediate(resolve));
        expect(service.hasInFlightRequests()).toBe(true);
        expect(manager.acquireRef).toHaveBeenCalledWith('vision-runtime');
        expect(await service.waitForIdle(50)).toBe(false);

        finishResponse();
        await expect(pending).resolves.toEqual({ response: 'ok' });
        expect(service.hasInFlightRequests()).toBe(false);
        expect(manager.releaseRef).toHaveBeenCalledWith('vision-runtime');
        expect(await service.waitForIdle(50)).toBe(true);
      } finally {
        requestSpy.mockRestore();
      }
    });
    // The stderr tail is whatever the runtime last wrote: its load banner
    // names the GPU backend, and "cuda" in the message made a rejected image
    // a retryable error.
    test('an error the runtime answers with keeps stderr text out of its message', async () => {
      const http = require('http');
      await startReadyServer();
      service._ensureServer = jest.fn().mockResolvedValue(undefined);
      service._recentStderr =
        'clip_ctx: CLIP using CUDA0 backend\nload_hparams: projector: mlp\ndecode: failed to find a memory slot for batch of size 1024';
      const requestSpy = jest.spyOn(http, 'request').mockImplementation((options, callback) => {
        const req = new EventEmitter();
        req.setTimeout = jest.fn();
        req.write = jest.fn();
        req.destroy = jest.fn();
        req.end = jest.fn(() => {
          const res = new EventEmitter();
          res.statusCode = 400;
          callback(res);
          res.emit(
            'data',
            JSON.stringify({ error: { message: 'Failed to load image or audio file' } })
          );
          res.emit('end');
        });
        return req;
      });

      try {
        const error = await service
          .analyzeImage({
            imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
            config: { modelPath: '/models/vision.gguf', contextSize: 4096, threads: 4 }
          })
          .catch((e) => e);

        expect(error.message).toBe('Failed to load image or audio file');
        expect(error.visionRuntimeHint).toMatch(/CUDA0/);
      } finally {
        requestSpy.mockRestore();
      }
    });

    describe('the hold a request takes on the registration', () => {
      const image = {
        imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
        config: { modelPath: '/models/vision.gguf', contextSize: 4096, threads: 4, gpuLayers: -1 }
      };

      /** A child that exits as soon as shutdown() kills it. */
      function exitingProcess() {
        return {
          kill: jest.fn(),
          once: jest.fn((event, cb) => {
            if (event === 'exit') cb(0, null);
          }),
          removeListener: jest.fn(),
          removeAllListeners: jest.fn()
        };
      }

      function failingRequest(message) {
        const http = require('http');
        return jest.spyOn(http, 'request').mockImplementation(() => {
          const req = new EventEmitter();
          req.setTimeout = jest.fn();
          req.write = jest.fn();
          req.destroy = jest.fn();
          req.end = jest.fn(() => process.nextTick(() => req.emit('error', new Error(message))));
          return req;
        });
      }

      test('a request that times out gives its hold back although the runtime was shut down', async () => {
        await startReadyServer();
        service._ensureServer = jest.fn().mockResolvedValue(undefined);
        service._process = exitingProcess();
        const requestSpy = failingRequest('Vision request timed out');

        try {
          await expect(service.analyzeImage(image)).rejects.toThrow('timed out');
        } finally {
          requestSpy.mockRestore();
        }

        // The timeout restarts the runtime, which drops the registration
        // before the request is over.
        expect(manager.unregisterExternalConsumer).toHaveBeenCalledWith('vision-runtime');
        expect(manager.acquireRef).toHaveBeenCalledTimes(1);
        expect(manager.releaseRef).toHaveBeenCalledTimes(1);
        expect(manager.releaseRef).toHaveBeenCalledWith('vision-runtime');
        expect(service.hasInFlightRequests()).toBe(false);
      });

      describe('two images at once on the one-request runtime', () => {
        /**
         * Requests stay open until the test ends them, as on a runtime that
         * is still working. `sent` lists them in the order they went out.
         */
        function heldRequests() {
          const http = require('http');
          const sent = [];
          const spy = jest.spyOn(http, 'request').mockImplementation((options, callback) => {
            const req = new EventEmitter();
            const entry = { open: false };
            req.setTimeout = jest.fn();
            req.write = jest.fn();
            req.destroy = jest.fn((error) => {
              entry.open = false;
              if (error) req.emit('error', error);
            });
            req.end = jest.fn(() => {
              entry.open = true;
            });
            entry.timeOut = () => {
              entry.open = false;
              req.emit('error', new Error('Vision request timed out'));
            };
            entry.answer = (content) => {
              entry.open = false;
              const res = new EventEmitter();
              res.statusCode = 200;
              callback(res);
              res.emit('data', JSON.stringify({ choices: [{ message: { content } }] }));
              res.emit('end');
            };
            sent.push(entry);
            return req;
          });
          return { sent, spy };
        }

        const turn = () => new Promise((resolve) => setImmediate(resolve));

        test('a request that times out does not restart the runtime under the other image', async () => {
          await startReadyServer();
          const { sent, spy } = heldRequests();
          /** Requests on the wire each time the runtime was killed. */
          const openAtKill = [];
          const runningProcess = () => {
            const proc = exitingProcess();
            proc.kill = jest.fn(() => {
              openAtKill.push(sent.filter((entry) => entry.open).length);
            });
            return proc;
          };
          service._process = runningProcess();
          // The restart: the next image finds no runtime and starts one.
          service._ensureServer = jest.fn(async () => {
            if (!service._process) {
              service._process = runningProcess();
              service._port = 4321;
            }
          });

          try {
            const first = service.analyzeImage(image).catch((error) => error);
            const second = service.analyzeImage(image).catch((error) => error);
            await turn();
            expect(service.hasInFlightRequests()).toBe(true);

            sent[0].timeOut();
            expect((await first).message).toBe('Vision request timed out');

            for (let i = 0; i < 5 && sent.length < 2; i += 1) await turn();
            sent[sent.length - 1].answer('a cat');

            expect(openAtKill).toEqual([0]);
            expect(await second).toEqual({ response: 'a cat' });
            expect(service.hasInFlightRequests()).toBe(false);
          } finally {
            spy.mockRestore();
          }
        });

        test('an image cancelled while it waits its turn leaves the runtime and the other image alone', async () => {
          await startReadyServer();
          service._ensureServer = jest.fn().mockResolvedValue(undefined);
          service.shutdown = jest.fn().mockResolvedValue(undefined);
          const { sent, spy } = heldRequests();
          const controller = new AbortController();

          try {
            const first = service.analyzeImage(image);
            const second = service
              .analyzeImage({ ...image, signal: controller.signal })
              .catch((error) => error);
            await turn();

            controller.abort();
            const cancelled = await second;
            expect(cancelled.name).toBe('AbortError');
            expect(sent).toHaveLength(1);
            expect(service.shutdown).not.toHaveBeenCalled();

            sent[0].answer('a dog');
            await expect(first).resolves.toEqual({ response: 'a dog' });

            // The cancelled image gave its turn back: the next one runs.
            const third = service.analyzeImage(image);
            for (let i = 0; i < 5 && sent.length < 2; i += 1) await turn();
            sent[1].answer('a bird');
            await expect(third).resolves.toEqual({ response: 'a bird' });
            expect(service.hasInFlightRequests()).toBe(false);
          } finally {
            spy.mockRestore();
          }
        });
      });

      test('a request that began before the runtime registered is held once and released once', async () => {
        const end = service._beginRequest();
        expect(manager.acquireRef).not.toHaveBeenCalled();

        await startReadyServer();
        expect(manager.acquireRef).toHaveBeenCalledTimes(1);

        end();
        end();
        expect(manager.releaseRef).toHaveBeenCalledTimes(1);
        expect(service.hasInFlightRequests()).toBe(false);
      });

      test('an image counts as in flight while its runtime is still starting', async () => {
        let finishStart;
        service._ensureServer = jest.fn(
          () =>
            new Promise((resolve) => {
              finishStart = resolve;
            })
        );
        const pending = service.analyzeImage(image).catch((error) => error);
        await new Promise((resolve) => setImmediate(resolve));

        // A text load that looks now must see the image, or it shuts down
        // the runtime the image is waiting for.
        expect(service.hasInFlightRequests()).toBe(true);

        finishStart();
        await pending;
        expect(service.hasInFlightRequests()).toBe(false);
      });

      test('a request that never held the registration releases nothing', async () => {
        const end = service._beginRequest();
        end();
        expect(manager.acquireRef).not.toHaveBeenCalled();
        expect(manager.releaseRef).not.toHaveBeenCalled();
      });

      test('a shutdown while the runtime size is being measured leaves nothing registered', async () => {
        let finishEstimate;
        service.estimateRuntimeMemoryBytes = jest.fn(
          () =>
            new Promise((resolve) => {
              finishEstimate = () => resolve(5 * GiB);
            })
        );
        const child = createFakeChild();
        const { spawn } = require('child_process');
        spawn.mockReturnValue(child);
        service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
        service._waitForHealth = jest.fn().mockResolvedValue(undefined);
        const starting = service
          ._startServer({ modelPath: '/models/vision.gguf', mmprojPath: '/models/mmproj.gguf' })
          .catch(() => {});
        for (let i = 0; i < 20 && !finishEstimate; i += 1) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        expect(typeof finishEstimate).toBe('function');

        // The runtime goes away (crash, or a text load taking its memory).
        child.emit('exit', 1, null);
        finishEstimate();
        await starting;

        expect(manager.registerExternalConsumer).not.toHaveBeenCalled();
        expect(service._memoryRegistration).toBeNull();
      });
    });
  });

  describe('startup-failure latch', () => {
    const validConfig = { modelPath: '/m.gguf' };

    test('a startup failure sets the latch', async () => {
      service._ensureServer = jest.fn().mockRejectedValue(new Error('spawn failed'));

      await expect(service.analyzeImage({ config: validConfig })).rejects.toThrow('spawn failed');

      expect(service._startupFailureAt).toBeGreaterThan(0);
    });

    test('a start refused for memory is not a startup failure', async () => {
      // Another model holds the memory for now; the runtime is not broken,
      // and the next image must not be turned away by the cooldown.
      const refused = Object.assign(new Error('memory budget exceeded'), {
        code: 'MODEL_MEMORY_BUDGET_EXCEEDED'
      });
      service._ensureServer = jest.fn().mockRejectedValue(refused);

      await expect(service.analyzeImage({ config: validConfig })).rejects.toBe(refused);

      expect(service._startupFailureAt).toBe(0);
      expect(service._startupFailureStreak).toBe(0);
    });

    test('an exited-after-startup failure sets the latch', async () => {
      service._ensureServer = jest.fn().mockResolvedValue(undefined);
      // _process/_port stay null -> "server exited after startup" branch

      await expect(service.analyzeImage({ config: validConfig })).rejects.toThrow(/not running/i);

      expect(service._startupFailureAt).toBeGreaterThan(0);
    });

    test('fails fast without a spawn attempt while the cooldown is active', async () => {
      service._startupFailureAt = Date.now();
      service._ensureServer = jest.fn();

      const promise = service.analyzeImage({ config: validConfig });
      await expect(promise).rejects.toThrow(/vision runtime/i);
      await expect(promise).rejects.toMatchObject({ code: 'VISION_UNAVAILABLE' });

      expect(service._ensureServer).not.toHaveBeenCalled();
    });

    test('re-attempts startup once the cooldown has expired', async () => {
      service._startupFailureAt = Date.now() - 61_000;
      service._ensureServer = jest.fn().mockRejectedValue(new Error('still broken'));

      await expect(service.analyzeImage({ config: validConfig })).rejects.toThrow('still broken');

      expect(service._ensureServer).toHaveBeenCalledTimes(1);
    });

    test('a successful startup clears the latch', async () => {
      service._startupFailureAt = Date.now() - 61_000;
      service._ensureServer = jest.fn().mockImplementation(async () => {
        service._process = { pid: 4242 };
        service._port = 8080;
        // Force a post-startup failure so the test never reaches the HTTP call
        service._multimodalCapable = false;
      });

      await expect(service.analyzeImage({ config: validConfig })).rejects.toMatchObject({
        code: 'VISION_NO_MULTIMODAL'
      });

      expect(service._startupFailureAt).toBe(0);
    });

    test('consecutive startup failures escalate the cooldown [F-080]', async () => {
      service._startupFailureStreak = 2; // second consecutive failure -> 120s window
      service._startupFailureAt = Date.now() - 61_000; // past the flat 60s window
      service._ensureServer = jest.fn();

      const promise = service.analyzeImage({ config: validConfig });
      await expect(promise).rejects.toMatchObject({ code: 'VISION_UNAVAILABLE' });
      expect(service._ensureServer).not.toHaveBeenCalled();
    });

    test('escalated cooldown is capped at 15 minutes [F-080]', async () => {
      service._startupFailureStreak = 30; // uncapped this would be ~2^29 minutes
      service._startupFailureAt = Date.now() - 901_000; // just past the 15m cap
      service._ensureServer = jest.fn().mockRejectedValue(new Error('still broken'));

      await expect(service.analyzeImage({ config: validConfig })).rejects.toThrow('still broken');

      expect(service._ensureServer).toHaveBeenCalledTimes(1); // cap expired -> real retry
      expect(service._startupFailureStreak).toBe(31); // and the failure extends the streak
    });

    test('a successful startup resets the failure streak [F-080]', async () => {
      service._startupFailureStreak = 3; // 240s window...
      service._startupFailureAt = Date.now() - 300_000; // ...already elapsed
      service._ensureServer = jest.fn().mockImplementation(async () => {
        service._process = { pid: 4242 };
        service._port = 8080;
        // Force a post-startup failure so the test never reaches the HTTP call
        service._multimodalCapable = false;
      });

      await expect(service.analyzeImage({ config: validConfig })).rejects.toMatchObject({
        code: 'VISION_NO_MULTIMODAL'
      });

      expect(service._startupFailureStreak).toBe(0);
      expect(service._startupFailureAt).toBe(0);
    });
  });

  describe('UTF-8 stream decoding', () => {
    test('reassembles multi-byte characters split across chunks', () => {
      const messages = [];
      const decoder = _createUtf8ChunkDecoder((text) => messages.push(text));
      const emDash = Buffer.from('—', 'utf8');

      decoder.push(emDash.slice(0, 2));
      decoder.push(emDash.slice(2));
      decoder.end();

      expect(messages.join('')).toBe('—');
    });
  });

  describe('isAvailable', () => {
    test('returns true when env path exists', async () => {
      const original = process.env.STRATOSORT_LLAMA_SERVER_PATH;
      process.env.STRATOSORT_LLAMA_SERVER_PATH = '/mock/server';
      jest.spyOn(fs.promises, 'access').mockResolvedValue(undefined);

      expect(await service.isAvailable()).toBe(true);

      process.env.STRATOSORT_LLAMA_SERVER_PATH = original;
    });

    test('returns false when no binary found', async () => {
      delete process.env.STRATOSORT_LLAMA_SERVER_PATH;
      jest.spyOn(fs.promises, 'access').mockRejectedValue(new Error('Not found'));

      expect(await service.isAvailable()).toBe(false);
    });
  });

  describe('analyzeImage', () => {
    test('throws when no model path provided', async () => {
      await expect(service.analyzeImage({})).rejects.toThrow(/no model path/i);
    });

    test('throws when projector required but missing', async () => {
      await expect(
        service.analyzeImage({
          config: { modelPath: '/model.gguf', mmprojRequired: true }
        })
      ).rejects.toThrow(/projector/i);
    });

    test('throws when no image data provided', async () => {
      // Simulate server already running
      service._process = { kill: jest.fn() };
      service._port = 8080;
      service._activeConfig = {
        modelPath: '/model.gguf',
        mmprojPath: null,
        contextSize: 4096,
        threads: 4,
        gpuLayers: -1
      };

      // Mock _ensureServer to be a no-op (server already matches)
      service._ensureServer = jest.fn().mockResolvedValue(undefined);

      await expect(
        service.analyzeImage({
          config: {
            modelPath: '/model.gguf',
            contextSize: 4096,
            threads: 4,
            gpuLayers: -1
          }
        })
      ).rejects.toThrow(/Vision input not found/i);
    });

    test('uses per-request timeout override when provided', async () => {
      const http = require('http');
      let observedTimeoutMs = null;
      service._process = { kill: jest.fn() };
      service._port = 8080;
      service._ensureServer = jest.fn().mockResolvedValue(undefined);

      const requestSpy = jest.spyOn(http, 'request').mockImplementation((options, callback) => {
        const req = new EventEmitter();
        req.setTimeout = jest.fn((timeoutMs) => {
          observedTimeoutMs = timeoutMs;
        });
        req.write = jest.fn();
        req.end = jest.fn(() => {
          const res = new EventEmitter();
          res.statusCode = 200;
          callback(res);
          process.nextTick(() => {
            res.emit('data', JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
            res.emit('end');
          });
        });
        req.destroy = jest.fn();
        return req;
      });

      try {
        const result = await service.analyzeImage({
          imageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB',
          timeoutMs: 123456,
          config: {
            modelPath: '/model.gguf',
            contextSize: 4096,
            threads: 4,
            gpuLayers: -1
          }
        });

        expect(result).toEqual({ response: 'ok' });
        expect(observedTimeoutMs).toBe(123456);
      } finally {
        requestSpy.mockRestore();
      }
    });

    describe('a request whose caller has already given up', () => {
      const config = { modelPath: '/model.gguf', contextSize: 4096, threads: 4, gpuLayers: -1 };
      const imageBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
      /** Fail with a message instead of hanging until Jest's own timeout. */
      const settlesSoon = (promise) =>
        Promise.race([
          promise,
          new Promise((_, reject) => {
            const timer = setTimeout(() => reject(new Error('analyzeImage never settled')), 500);
            timer.unref?.();
          })
        ]);
      /** A request double that reports a destroy the way Node does: an async 'error'. */
      const spyOnHttpRequest = () => {
        const http = require('http');
        return jest.spyOn(http, 'request').mockImplementation(() => {
          const req = new EventEmitter();
          req.setTimeout = jest.fn();
          req.write = jest.fn();
          req.end = jest.fn();
          req.destroy = jest.fn((err) => {
            process.nextTick(() => req.emit('error', err));
          });
          return req;
        });
      };

      test('aborted while the runtime was starting: rejects, holds nothing, keeps the runtime', async () => {
        const controller = new AbortController();
        service._process = { kill: jest.fn() };
        service._port = 8080;
        // The batch is cancelled during the (long) server start.
        service._ensureServer = jest.fn(async () => controller.abort());
        service.shutdown = jest.fn().mockResolvedValue(undefined);
        const scheduleIdle = jest.spyOn(service, 'scheduleIdleShutdown');
        const requestSpy = spyOnHttpRequest();

        try {
          await expect(
            settlesSoon(service.analyzeImage({ imageBase64, signal: controller.signal, config }))
          ).rejects.toThrow(/aborted/i);
          expect(requestSpy).not.toHaveBeenCalled();
          expect(service.hasInFlightRequests()).toBe(false);
          // The runtime has just become ready and is healthy: the next image
          // must not pay another start.
          expect(service.shutdown).not.toHaveBeenCalled();
          expect(scheduleIdle).toHaveBeenCalled();
        } finally {
          requestSpy.mockRestore();
        }
      });

      test('aborted before the call: does not start the runtime', async () => {
        const controller = new AbortController();
        controller.abort();
        service._ensureServer = jest.fn().mockResolvedValue(undefined);
        const requestSpy = spyOnHttpRequest();

        try {
          await expect(
            settlesSoon(service.analyzeImage({ imageBase64, signal: controller.signal, config }))
          ).rejects.toThrow(/aborted/i);
          expect(service._ensureServer).not.toHaveBeenCalled();
          expect(requestSpy).not.toHaveBeenCalled();
        } finally {
          requestSpy.mockRestore();
        }
      });

      test('aborted while the image file is read: the request settles and releases its hold', async () => {
        const controller = new AbortController();
        service._process = { kill: jest.fn() };
        service._port = 8080;
        service._ensureServer = jest.fn().mockResolvedValue(undefined);
        service.shutdown = jest.fn().mockResolvedValue(undefined);
        const readSpy = jest.spyOn(fs.promises, 'readFile').mockImplementation(async () => {
          controller.abort();
          return Buffer.from('not-a-real-image');
        });
        const requestSpy = spyOnHttpRequest();

        try {
          await expect(
            settlesSoon(
              service.analyzeImage({ imagePath: '/x/photo.png', signal: controller.signal, config })
            )
          ).rejects.toThrow(/aborted/i);
          expect(service.hasInFlightRequests()).toBe(false);
        } finally {
          readSpy.mockRestore();
          requestSpy.mockRestore();
        }
      });

      test('a failure after the runtime is up still schedules its idle shutdown', async () => {
        service._process = { kill: jest.fn() };
        service._port = 8080;
        service._ensureServer = jest.fn().mockResolvedValue(undefined);
        const scheduleIdle = jest.spyOn(service, 'scheduleIdleShutdown');
        const readSpy = jest
          .spyOn(fs.promises, 'readFile')
          .mockRejectedValue(Object.assign(new Error('ENOENT: no such file'), { code: 'ENOENT' }));

        try {
          await expect(service.analyzeImage({ imagePath: '/x/gone.png', config })).rejects.toThrow(
            /ENOENT/
          );
          expect(scheduleIdle).toHaveBeenCalled();
        } finally {
          readSpy.mockRestore();
        }
      });
    });
  });

  describe('requestJson', () => {
    const { _requestJson } = require('../src/main/services/VisionService');

    test('a signal aborted before the call rejects without creating a request', async () => {
      const http = require('http');
      const requestSpy = jest.spyOn(http, 'request');
      const controller = new AbortController();
      controller.abort();
      try {
        await expect(
          _requestJson({ method: 'GET', port: 1, path: '/health', signal: controller.signal })
        ).rejects.toMatchObject({ name: 'AbortError', message: 'Vision request aborted' });
        expect(requestSpy).not.toHaveBeenCalled();
      } finally {
        requestSpy.mockRestore();
      }
    });

    test('an abort during the request rejects and removes its listener from the signal', async () => {
      const http = require('http');
      const requestSpy = jest.spyOn(http, 'request').mockImplementation(() => {
        const req = new EventEmitter();
        req.setTimeout = jest.fn();
        req.write = jest.fn();
        req.end = jest.fn();
        req.destroy = jest.fn((err) => process.nextTick(() => req.emit('error', err)));
        return req;
      });
      const controller = new AbortController();
      const removeSpy = jest.spyOn(controller.signal, 'removeEventListener');
      try {
        const pending = _requestJson({
          method: 'POST',
          port: 1,
          path: '/v1/chat/completions',
          body: { a: 1 },
          signal: controller.signal
        });
        controller.abort();
        await expect(pending).rejects.toThrow('Vision request aborted');
        expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function));
      } finally {
        requestSpy.mockRestore();
      }
    });
  });

  describe('requestJson against a runtime that stops part way through its answer', () => {
    const { _requestJson } = require('../src/main/services/VisionService');
    const http = require('http');
    let server;
    let port;
    let respond;

    beforeEach(async () => {
      server = http.createServer((req, res) => respond(req, res));
      await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
      port = server.address().port;
    });
    afterEach(async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    });

    const outcomeOf = (pending) =>
      Promise.race([
        pending.then(
          (value) => ({ settled: 'resolved', value }),
          (error) => ({ settled: 'rejected', message: error.message })
        ),
        new Promise((resolve) => setTimeout(() => resolve({ settled: 'never' }), 1500))
      ]);

    test('rejects when the connection closes before the whole answer arrived', async () => {
      // The runtime crashed, or was stopped, after its headers went out.
      respond = (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 200 });
        res.write('{"choices":[');
        setTimeout(() => res.socket.destroy(), 20);
      };

      const outcome = await outcomeOf(
        _requestJson({ method: 'POST', port, path: '/v1/chat/completions', body: { a: 1 } })
      );

      expect(outcome).toEqual({
        settled: 'rejected',
        message: 'Vision response ended before it was complete'
      });
    });

    test('still resolves with an answer that arrived whole', async () => {
      respond = (_req, res) => {
        const body = JSON.stringify({ choices: [{ message: { content: 'a cat' } }] });
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        });
        res.end(body);
      };

      const outcome = await outcomeOf(
        _requestJson({ method: 'POST', port, path: '/v1/chat/completions', body: { a: 1 } })
      );

      expect(outcome).toEqual({
        settled: 'resolved',
        value: { status: 200, json: { choices: [{ message: { content: 'a cat' } }] } }
      });
    });

    test('keeps the timeout as the reason when that is what ended the request', async () => {
      respond = (_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': 200 });
        res.write('{"choices":[');
      };

      const outcome = await outcomeOf(
        _requestJson({
          method: 'POST',
          port,
          path: '/v1/chat/completions',
          body: { a: 1 },
          timeoutMs: 100
        })
      );

      expect(outcome).toEqual({ settled: 'rejected', message: 'Vision request timed out' });
    });
  });

  describe('idle shutdown', () => {
    afterEach(() => {
      jest.useRealTimers();
    });

    test('a request still in flight when the idle timer fires keeps the runtime', async () => {
      jest.useFakeTimers();
      service._idleKeepAliveMs = 1000;
      service._process = { kill: jest.fn() };
      service.shutdown = jest.fn().mockResolvedValue(undefined);

      const endRequest = service._beginRequest();
      service.scheduleIdleShutdown('test');
      jest.advanceTimersByTime(1000);
      expect(service.shutdown).not.toHaveBeenCalled();

      // Once the request is done the re-armed timer shuts the runtime down.
      endRequest();
      jest.advanceTimersByTime(1000);
      expect(service.shutdown).toHaveBeenCalledTimes(1);
    });
  });

  describe('shutdown', () => {
    test('handles shutdown when no process running', async () => {
      service._process = null;

      // Should not throw
      await expect(service.shutdown()).resolves.toBeUndefined();
    });

    test('kills process and clears state on shutdown', async () => {
      const mockProc = {
        kill: jest.fn(),
        once: jest.fn((event, cb) => {
          if (event === 'exit') cb(0, null);
        })
      };
      service._process = mockProc;
      service._port = 8080;
      service._activeConfig = { modelPath: '/m.gguf' };
      service._startPromise = Promise.resolve();

      await service.shutdown();

      expect(mockProc.kill).toHaveBeenCalled();
      expect(service._process).toBeNull();
      expect(service._port).toBeNull();
      expect(service._activeConfig).toBeNull();
    });

    test('concurrent shutdown calls both resolve without error', async () => {
      const mockProc = {
        kill: jest.fn(),
        once: jest.fn((event, cb) => {
          if (event === 'exit') setTimeout(() => cb(0, null), 10);
        })
      };
      service._process = mockProc;

      // Both calls should resolve cleanly (second one gets the cached promise)
      await expect(Promise.all([service.shutdown(), service.shutdown()])).resolves.toBeDefined();

      // Process should only be killed once
      expect(mockProc.kill).toHaveBeenCalledTimes(1);
    });
  });

  // Seen live: the graphics driver faulted mid-request, the request hung to
  // the analysis timeout, and llama-server could not be killed. Every later
  // image hung to the same timeout on the dead runtime.
  describe('a runtime that survives SIGKILL', () => {
    const validConfig = { modelPath: '/m.gguf' };
    const WEDGED_CODE = 'vision.runtime-wedged';
    const tracker = require('../src/main/services/DegradedStateTracker').getInstance();

    /**
     * A child that ignores every kill when `diesOnSigkill` is false. With
     * `diesOnSigterm` it stops on the polite kill already.
     */
    function createChild({ diesOnSigkill, diesOnSigterm = false }) {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.pid = 31337;
      child.exitCode = null;
      child.signalCode = null;
      child.kill = jest.fn((signal = 'SIGTERM') => {
        if ((signal === 'SIGKILL' && diesOnSigkill) || (signal === 'SIGTERM' && diesOnSigterm)) {
          child.signalCode = signal;
          child.emit('exit', null, signal);
        }
      });
      return child;
    }

    async function shutDownWith(child) {
      service._process = child;
      service._port = 8080;
      service._isReady = true;
      jest.useFakeTimers();
      try {
        const done = service.shutdown();
        // 5 s for the polite kill, 2 s to confirm the SIGKILL landed.
        await jest.advanceTimersByTimeAsync(7500);
        await done;
      } finally {
        jest.useRealTimers();
      }
    }

    afterEach(() => {
      tracker._reset();
    });

    test('marks the runtime wedged and raises the degraded state', async () => {
      await shutDownWith(createChild({ diesOnSigkill: false }));

      expect(service.isRuntimeWedged()).toBe(true);
      expect(tracker.isRaised(WEDGED_CODE)).toBe(true);
      const flag = tracker.list().find((f) => f.code === WEDGED_CODE);
      expect(flag).toMatchObject({ subsystem: 'vision', severity: 'error' });
      expect(flag.message).toMatch(/restart StratoSort/);
      expect(flag.detail).toMatchObject({ pid: 31337 });
    });

    test('later images fail at once with a clear error and spawn nothing', async () => {
      const { spawn } = require('child_process');
      await shutDownWith(createChild({ diesOnSigkill: false }));
      service._ensureServer = jest.fn();

      const promise = service.analyzeImage({ config: validConfig, imageBase64: 'iVBORw0KGgo' });
      await expect(promise).rejects.toMatchObject({ code: 'VISION_RUNTIME_WEDGED' });
      await expect(promise).rejects.toThrow(
        /vision runtime is stuck in the graphics driver.*restart StratoSort.*reboot/i
      );

      expect(service._ensureServer).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
      // A wedge is not a startup failure: no cooldown that would later expire
      // into a spawn on the same dead GPU.
      expect(service._startupFailureAt).toBe(0);
    });

    test('an image already waiting for the runtime does not spawn another', async () => {
      // It passed analyzeImage's checks before the wedge, then waited its
      // turn behind the request whose timeout found the runtime stuck.
      service._startServer = jest.fn();
      service._markRuntimeWedged(31337);

      await expect(service._ensureServer(validConfig)).rejects.toMatchObject({
        code: 'VISION_RUNTIME_WEDGED'
      });
      expect(service._startServer).not.toHaveBeenCalled();

      await expect(
        service._analyzeImageWithRuntime({ config: validConfig, imageBase64: 'iVBORw0KGgo' })
      ).rejects.toMatchObject({ code: 'VISION_RUNTIME_WEDGED' });
      expect(service._startupFailureStreak).toBe(0);
    });

    test('a runtime that SIGKILL does stop is restarted for the next image', async () => {
      await shutDownWith(createChild({ diesOnSigkill: true }));

      expect(service.isRuntimeWedged()).toBe(false);
      expect(tracker.isRaised(WEDGED_CODE)).toBe(false);

      service._ensureServer = jest.fn().mockRejectedValue(new Error('spawn failed'));
      await expect(service.analyzeImage({ config: validConfig })).rejects.toThrow('spawn failed');
      expect(service._ensureServer).toHaveBeenCalledTimes(1);
    });

    // The driver can fault while the runtime is still loading: the health
    // check times out and the runtime ignores the kill that follows. That
    // orphan used to go unnoticed, and each retry after the cooldown spawned
    // another runtime beside it on the same GPU.
    describe('when the start fails', () => {
      const image = { config: validConfig, imageBase64: 'iVBORw0KGgo' };

      function failHealthCheckWith(child) {
        const { spawn } = require('child_process');
        spawn.mockReturnValue(child);
        service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
        service._reserveRuntimeMemory = jest.fn().mockResolvedValue(() => {});
        service._waitForHealth = jest
          .fn()
          .mockRejectedValue(new Error('Vision runtime failed to start in time'));
        return spawn;
      }

      test('a runtime that outlives SIGKILL is marked wedged and nothing else is spawned', async () => {
        const child = createChild({ diesOnSigkill: false });
        const spawn = failHealthCheckWith(child);

        jest.useFakeTimers();
        let outcome;
        try {
          const first = service.analyzeImage(image).catch((error) => error);
          // 5 s for the polite kill, 2 s to confirm the SIGKILL landed.
          await jest.advanceTimersByTimeAsync(7500);
          outcome = await first;
        } finally {
          jest.useRealTimers();
        }

        expect(child.kill).toHaveBeenNthCalledWith(1);
        expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
        expect(outcome).toMatchObject({ code: 'VISION_RUNTIME_WEDGED' });
        expect(service.isRuntimeWedged()).toBe(true);
        expect(tracker.isRaised(WEDGED_CODE)).toBe(true);
        expect(tracker.list().find((f) => f.code === WEDGED_CODE).detail).toMatchObject({
          pid: 31337
        });
        // Not an ordinary startup failure: no cooldown to expire into a spawn.
        expect(service._startupFailureAt).toBe(0);
        expect(service._startupFailureStreak).toBe(0);

        // The next image is turned away at once, with no second runtime.
        service._startupFailureAt = Date.now() - 3_600_000;
        await expect(service.analyzeImage(image)).rejects.toMatchObject({
          code: 'VISION_RUNTIME_WEDGED'
        });
        expect(spawn).toHaveBeenCalledTimes(1);
      });

      test('a runtime that stops on the kill keeps the cooldown and the retry', async () => {
        const child = createChild({ diesOnSigkill: true, diesOnSigterm: true });
        const spawn = failHealthCheckWith(child);

        // Real timers: a runtime that stops at once costs no kill wait.
        await expect(service.analyzeImage(image)).rejects.toThrow(
          'Vision runtime failed to start in time'
        );

        expect(child.kill).toHaveBeenCalledTimes(1);
        expect(service.isRuntimeWedged()).toBe(false);
        expect(tracker.isRaised(WEDGED_CODE)).toBe(false);
        expect(service._startupFailureAt).toBeGreaterThan(0);
        expect(service._startupFailureStreak).toBe(1);

        // Inside the cooldown: refused without a spawn.
        await expect(service.analyzeImage(image)).rejects.toMatchObject({
          code: 'VISION_UNAVAILABLE'
        });
        expect(spawn).toHaveBeenCalledTimes(1);

        // After it: tried again.
        spawn.mockReturnValue(createChild({ diesOnSigkill: true, diesOnSigterm: true }));
        service._startupFailureAt = Date.now() - 61_000;
        await expect(service.analyzeImage(image)).rejects.toThrow(
          'Vision runtime failed to start in time'
        );
        expect(spawn).toHaveBeenCalledTimes(2);
        expect(service._startupFailureStreak).toBe(2);
      });

      test('a runtime that needs SIGKILL is not wedged', async () => {
        const child = createChild({ diesOnSigkill: true });
        failHealthCheckWith(child);

        jest.useFakeTimers();
        let outcome;
        try {
          const first = service.analyzeImage(image).catch((error) => error);
          await jest.advanceTimersByTimeAsync(5500);
          outcome = await first;
        } finally {
          jest.useRealTimers();
        }

        expect(child.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
        expect(outcome.message).toBe('Vision runtime failed to start in time');
        expect(service.isRuntimeWedged()).toBe(false);
        expect(service._startupFailureStreak).toBe(1);
      });

      test('a runtime that exited during startup is not killed or waited on', async () => {
        const child = createChild({ diesOnSigkill: false });
        const { spawn } = require('child_process');
        spawn.mockReturnValue(child);
        service._ensureBinary = jest.fn().mockResolvedValue('/mock/llama-server');
        service._reserveRuntimeMemory = jest.fn().mockResolvedValue(() => {});
        service._waitForHealth = jest.fn(() => new Promise(() => {}));

        const outcome = service.analyzeImage(image).catch((error) => error);
        for (let i = 0; i < 20 && spawn.mock.calls.length === 0; i += 1) {
          await new Promise((resolve) => setImmediate(resolve));
        }
        await new Promise((resolve) => setImmediate(resolve));
        child.exitCode = 1;
        child.emit('exit', 1, null);

        expect((await outcome).message).toMatch(/exited during startup/);
        expect(child.kill).not.toHaveBeenCalled();
        expect(service.isRuntimeWedged()).toBe(false);
        expect(service._startupFailureStreak).toBe(1);
      });
    });
  });

  describe('_configMatches', () => {
    test('returns false when no active config', () => {
      service._activeConfig = null;
      expect(service._configMatches({ modelPath: '/m.gguf' })).toBe(false);
    });

    test('returns true when config matches', () => {
      const config = {
        modelPath: '/model.gguf',
        mmprojPath: '/proj.gguf',
        contextSize: 4096,
        threads: 4,
        gpuLayers: 33
      };
      service._activeConfig = { ...config };
      expect(service._configMatches(config)).toBe(true);
    });

    test('returns false when config differs', () => {
      service._activeConfig = {
        modelPath: '/old.gguf',
        mmprojPath: null,
        contextSize: 2048,
        threads: 2,
        gpuLayers: 0
      };
      expect(
        service._configMatches({
          modelPath: '/new.gguf',
          mmprojPath: null,
          contextSize: 4096,
          threads: 4,
          gpuLayers: 33
        })
      ).toBe(false);
    });
  });

  describe('_ensureBinary', () => {
    test('tracks bundled runtime variant key', async () => {
      const runtimePaths = require('../src/main/utils/runtimePaths');
      runtimePaths.resolveRuntimePath.mockReturnValue('/mock/bundled/llama-server');
      jest.spyOn(fs.promises, 'access').mockResolvedValue(undefined);
      service._activeConfig = { runtimeBackend: 'cpu' };

      const binaryPath = await service._ensureBinary();

      expect(binaryPath).toBe('/mock/bundled/llama-server');
      expect(service._binaryVariantKey).toBe('cpu');
    });

    test('restarts runtime download when requested variant changes', async () => {
      const runtimePaths = require('../src/main/utils/runtimePaths');
      runtimePaths.resolveRuntimePath.mockReturnValue('/missing/bundled/llama-server');
      jest.spyOn(fs.promises, 'access').mockRejectedValue(new Error('missing'));

      const downloadSpy = jest.spyOn(service, '_downloadRuntime').mockImplementation(async () => {
        service._binaryPath = `/runtime/${service._activeConfig?.runtimeBackend || 'auto'}/llama-server`;
        service._binaryVariantKey = service._activeConfig?.runtimeBackend || 'auto';
      });

      service._activeConfig = { runtimeBackend: 'auto' };
      const autoBinary = await service._ensureBinary();

      service._binaryPath = null;
      service._activeConfig = { runtimeBackend: 'cpu' };
      const cpuBinary = await service._ensureBinary();

      expect(autoBinary).toContain('/runtime/auto/');
      expect(cpuBinary).toContain('/runtime/cpu/');
      expect(downloadSpy).toHaveBeenCalledTimes(2);
    });

    describe('bundled and downloaded runtimes', () => {
      const originalPlatform = process.platform;
      const originalArch = process.arch;
      const downloadedBinary = '/mock/userData/runtime/llama.cpp/b9000/downloaded/llama-server.exe';
      let bundledPresent;

      beforeEach(() => {
        const runtimePaths = require('../src/main/utils/runtimePaths');
        Object.defineProperty(process, 'platform', { value: 'win32' });
        Object.defineProperty(process, 'arch', { value: 'x64' });
        runtimePaths.resolveRuntimePath.mockReturnValue('/mock/bundled/llama-server.exe');
        bundledPresent = true;
        jest.spyOn(fs.promises, 'access').mockImplementation(async (targetPath) => {
          const normalized = String(targetPath).replace(/\\/g, '/');
          if (
            (bundledPresent && normalized === '/mock/bundled/llama-server.exe') ||
            normalized.endsWith('/runtime/llama.cpp/b9000/runtime.json') ||
            normalized.endsWith('/runtime/llama.cpp/b9000/downloaded/llama-server.exe')
          ) {
            return undefined;
          }
          throw new Error('missing');
        });
        jest.spyOn(fs.promises, 'readFile').mockResolvedValue(
          JSON.stringify({
            binaryPath: downloadedBinary,
            assetName: 'llama-b9000-bin-win-cpu-x64.zip'
          })
        );
        service._activeConfig = { runtimeBackend: 'cpu' };
      });

      afterEach(() => {
        Object.defineProperty(process, 'platform', { value: originalPlatform });
        Object.defineProperty(process, 'arch', { value: originalArch });
      });

      test('prefers the bundled binary over a runtime downloaded into userData', async () => {
        expect(await service._ensureBinary()).toBe('/mock/bundled/llama-server.exe');
      });

      test('uses a downloaded runtime only while it matches its pinned archive', async () => {
        const { verifyExtractedRuntime } = require('../src/main/services/visionRuntimeIntegrity');
        bundledPresent = false;

        expect(await service._ensureBinary()).toBe(downloadedBinary);
        const [{ archives, binaryPath }] = verifyExtractedRuntime.mock.calls.at(-1);
        expect(binaryPath).toBe(downloadedBinary);
        expect(archives[0].expectedSha256).toBe(
          '8294e287933d3212aa93a32e1ceb800722bede14d9692d405679d4ba77cf05db'
        );

        // Tampered after the first use: the cached path is re-verified, refused,
        // and the runtime is fetched again instead of being run.
        verifyExtractedRuntime.mockResolvedValue({
          ok: false,
          reason: 'extracted file was modified'
        });
        const downloadSpy = jest.spyOn(service, '_downloadRuntime').mockImplementation(async () => {
          service._binaryPath = '/mock/redownloaded/llama-server.exe';
        });
        try {
          expect(await service._ensureBinary()).toBe('/mock/redownloaded/llama-server.exe');
          expect(downloadSpy).toHaveBeenCalledTimes(1);
        } finally {
          verifyExtractedRuntime.mockResolvedValue({ ok: true });
        }
      });
    });

    test('a packaged build ignores STRATOSORT_LLAMA_SERVER_PATH', async () => {
      const electron = require('electron');
      const runtimePaths = require('../src/main/utils/runtimePaths');
      runtimePaths.resolveRuntimePath.mockReturnValue('/mock/bundled/llama-server');
      jest.spyOn(fs.promises, 'access').mockResolvedValue(undefined);
      const previous = process.env.STRATOSORT_LLAMA_SERVER_PATH;
      process.env.STRATOSORT_LLAMA_SERVER_PATH = '/planted/llama-server';
      try {
        electron.app.isPackaged = true;
        expect(await service._ensureBinary()).toBe('/mock/bundled/llama-server');

        service._binaryPath = null;
        electron.app.isPackaged = false;
        expect(await service._ensureBinary()).toBe('/planted/llama-server');
      } finally {
        delete electron.app.isPackaged;
        if (previous === undefined) delete process.env.STRATOSORT_LLAMA_SERVER_PATH;
        else process.env.STRATOSORT_LLAMA_SERVER_PATH = previous;
      }
    });
  });

  describe('pinned runtime digests', () => {
    describe('GitHub release redirects', () => {
      const cdn =
        'https://release-assets.githubusercontent.com/github-production-release-asset/test';

      beforeEach(() => {
        require('electron').app.isPackaged = true;
        service._activeConfig = { runtimeBackend: 'cpu' };
      });

      afterEach(() => {
        delete require('electron').app.isPackaged;
        jest.restoreAllMocks();
      });

      function redirectTo(location) {
        const { Readable } = require('stream');
        return jest.spyOn(require('https'), 'get').mockImplementation((url, options, respond) => {
          const redirect = new URL(url).hostname === 'github.com';
          const response = Readable.from(redirect ? [] : [Buffer.from('not the pinned archive')]);
          response.statusCode = redirect ? 302 : 200;
          response.headers = redirect ? { location } : {};
          respond(response);
          return { on: jest.fn(), setTimeout: jest.fn() };
        });
      }

      test('follows the release CDN but verifies the original archive pin before extraction', async () => {
        const asset = await _getAssetConfig(undefined, 'cpu');
        const pin = _pinnedSha256(asset.tag, asset.assetName);
        expect(pin).toMatch(/^[a-f0-9]{64}$/);
        const get = redirectTo(cdn);
        await expect(service._downloadRuntime()).rejects.toThrow(
          `SHA-256 mismatch for ${cdn}: expected ${pin}`
        );
        expect(get.mock.calls.map(([url]) => url)).toEqual([asset.url, cdn]);
        expect(service._binaryPath).toBeNull();
      });

      test.each([
        ['http://release-assets.githubusercontent.com/file.zip', /must use https/],
        [
          'https://release-assets.githubusercontent.com.example.org/file.zip',
          /not in the allowlist/
        ],
        ['https://other.release-assets.githubusercontent.com/file.zip', /not in the allowlist/]
      ])('refuses a redirect to %s before making a second request', async (url, error) => {
        const get = redirectTo(url);
        await expect(service._downloadRuntime()).rejects.toThrow(error);
        expect(get).toHaveBeenCalledTimes(1);
      });
    });

    test('a packaged build accepts only digests pinned in code', () => {
      const electron = require('electron');
      const custom = 'a'.repeat(64);
      try {
        expect(_pinnedSha256('b9000', 'llama-b9000-bin-win-cpu-x64.zip', custom)).toBe(
          '8294e287933d3212aa93a32e1ceb800722bede14d9692d405679d4ba77cf05db'
        );
        expect(_pinnedSha256('custom', 'mirror.zip', custom)).toBe(custom);
        electron.app.isPackaged = true;
        expect(_pinnedSha256('custom', 'mirror.zip', custom)).toBeNull();
        expect(_pinnedSha256('b9999', 'llama-b9999-bin-win-cpu-x64.zip', null)).toBeNull();
      } finally {
        delete electron.app.isPackaged;
      }
    });

    test('a packaged build ignores the download URL override and refuses an unpinned runtime', async () => {
      const electron = require('electron');
      const previousUrl = process.env.STRATOSORT_LLAMA_CPP_URL;
      process.env.STRATOSORT_LLAMA_CPP_URL = 'https://github.com/example/mirror/llama.zip';
      try {
        // A dev run takes the override URL (tag "custom", no code pin).
        const customAsset = await _getAssetConfig();
        expect(customAsset.tag).toBe('custom');

        electron.app.isPackaged = true;
        const packagedAsset = await _getAssetConfig();
        expect(packagedAsset.tag).not.toBe('custom');
        expect(packagedAsset.url).not.toContain('example/mirror');
        expect(
          await service._verifyDownloadedRuntime('/mock/root', customAsset, {
            binaryPath: '/mock/root/llama-server'
          })
        ).toBe(false);
      } finally {
        delete electron.app.isPackaged;
        if (previousUrl === undefined) delete process.env.STRATOSORT_LLAMA_CPP_URL;
        else process.env.STRATOSORT_LLAMA_CPP_URL = previousUrl;
      }
    });
  });

  describe('detectBase64Mime / detectMimeFromPath', () => {
    test('detectBase64Mime maps known magic-number prefixes to MIME types', () => {
      expect(_detectBase64Mime('/9j/4AAQSkZJRg==')).toBe('image/jpeg');
      expect(_detectBase64Mime('iVBORw0KGgo=')).toBe('image/png');
      expect(_detectBase64Mime('R0lGODdh')).toBe('image/gif');
      expect(_detectBase64Mime('UklGRiQ=')).toBe('image/webp');
    });

    test('detectBase64Mime returns null for unknown prefixes and non-strings', () => {
      expect(_detectBase64Mime('AAAAunknownprefix')).toBeNull();
      expect(_detectBase64Mime('')).toBeNull();
      expect(_detectBase64Mime(null)).toBeNull();
      expect(_detectBase64Mime(undefined)).toBeNull();
      expect(_detectBase64Mime(12345)).toBeNull();
    });

    test('detectMimeFromPath maps known extensions case-insensitively', () => {
      expect(_detectMimeFromPath('/tmp/photo.png')).toBe('image/png');
      expect(_detectMimeFromPath('/tmp/photo.jpg')).toBe('image/jpeg');
      expect(_detectMimeFromPath('/tmp/photo.jpeg')).toBe('image/jpeg');
      expect(_detectMimeFromPath('/tmp/anim.GIF')).toBe('image/gif');
      expect(_detectMimeFromPath('/tmp/pic.WebP')).toBe('image/webp');
      expect(_detectMimeFromPath('/tmp/scan.bmp')).toBe('image/bmp');
      expect(_detectMimeFromPath('/tmp/scan.tif')).toBe('image/tiff');
      expect(_detectMimeFromPath('/tmp/scan.tiff')).toBe('image/tiff');
    });

    test('detectMimeFromPath returns null for unknown/missing extensions', () => {
      expect(_detectMimeFromPath('/tmp/document.txt')).toBeNull();
      expect(_detectMimeFromPath('/tmp/noextension')).toBeNull();
      expect(_detectMimeFromPath('')).toBeNull();
      expect(_detectMimeFromPath(null)).toBeNull();
      expect(_detectMimeFromPath(undefined)).toBeNull();
    });
  });

  describe('NVIDIA GPU detection for CUDA runtime', () => {
    const originalPlatform = process.platform;
    const originalArch = process.arch;
    let envBackup;

    const getSelectedRuntimeLog = () =>
      __mockLogger.info.mock.calls.find(
        ([message]) => message === '[VisionService] Selected vision runtime'
      );

    beforeEach(() => {
      _resetRuntimeCache();
      envBackup = { ...process.env };
      delete process.env.STRATOSORT_FORCE_SOFTWARE_GPU;
      delete process.env.ELECTRON_FORCE_SOFTWARE;
      delete process.env.STRATOSORT_LLM_GPU_BACKEND;
    });

    afterEach(() => {
      Object.defineProperty(process, 'platform', { value: originalPlatform });
      Object.defineProperty(process, 'arch', { value: originalArch });
      process.env = envBackup;
    });

    test('selects CUDA build when nvidia-smi succeeds on win32', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      Object.defineProperty(process, 'arch', { value: 'x64' });
      delete process.env.STRATOSORT_LLAMA_CPP_URL;
      delete process.env.STRATOSORT_LLAMA_SERVER_PATH;
      process.env.STRATOSORT_LLM_GPU_BACKEND = 'cuda';

      jest.spyOn(fs.promises, 'access').mockRejectedValue(new Error('Not found'));

      expect(await service.isAvailable()).toBe(false);

      const log = getSelectedRuntimeLog();
      expect(log).toBeTruthy();
      expect(log[1]).toEqual(expect.objectContaining({ resolvedBackend: 'cuda' }));
      expect(log[1].assetName).toMatch(/win-cuda/i);
    });

    test('falls back to Vulkan when nvidia-smi fails on win32', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      Object.defineProperty(process, 'arch', { value: 'x64' });
      delete process.env.STRATOSORT_LLAMA_CPP_URL;
      delete process.env.STRATOSORT_LLAMA_SERVER_PATH;
      delete process.env.STRATOSORT_PREFER_VULKAN;

      jest.spyOn(fs.promises, 'access').mockRejectedValue(new Error('Not found'));
      execFile.mockImplementation((cmd, args, opts, cb) => {
        const callback = typeof opts === 'function' ? opts : cb;
        if (cmd === 'nvidia-smi.exe' || (args && args[0] === 'nvidia-smi.exe')) {
          callback(new Error('not found'), '', '');
        } else {
          callback(new Error(`Unexpected command: ${cmd}`), '', '');
        }
      });

      expect(await service.isAvailable()).toBe(false);

      const log = getSelectedRuntimeLog();
      expect(log).toBeTruthy();
      expect(log[1]).toEqual(expect.objectContaining({ resolvedBackend: 'vulkan' }));
      expect(log[1].assetName).toMatch(/win-vulkan/i);
    });

    test('falls back to Vulkan when nvidia-smi fails and CIM has no NVIDIA adapter', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      Object.defineProperty(process, 'arch', { value: 'x64' });
      delete process.env.STRATOSORT_LLAMA_CPP_URL;
      delete process.env.STRATOSORT_LLAMA_SERVER_PATH;
      delete process.env.STRATOSORT_PREFER_VULKAN;

      jest.spyOn(fs.promises, 'access').mockRejectedValue(new Error('Not found'));
      execFile.mockImplementation((cmd, args, opts, cb) => {
        const callback = typeof opts === 'function' ? opts : cb;
        if (cmd === 'nvidia-smi.exe' || (args && args[0] === 'nvidia-smi.exe')) {
          callback(new Error('not found'), '', '');
        } else if (cmd === 'powershell') {
          callback(null, { toString: () => 'Intel UHD Graphics' }, '');
        } else {
          callback(new Error(`Unexpected command: ${cmd}`), '', '');
        }
      });

      expect(await service.isAvailable()).toBe(false);

      const log = getSelectedRuntimeLog();
      expect(log).toBeTruthy();
      expect(log[1]).toEqual(expect.objectContaining({ resolvedBackend: 'vulkan' }));
      expect(log[1].assetName).toMatch(/win-vulkan/i);
    });

    test('STRATOSORT_LLM_GPU_BACKEND=vulkan overrides CUDA detection', async () => {
      Object.defineProperty(process, 'platform', { value: 'win32' });
      Object.defineProperty(process, 'arch', { value: 'x64' });
      process.env.STRATOSORT_LLM_GPU_BACKEND = 'vulkan';
      delete process.env.STRATOSORT_LLAMA_CPP_URL;
      delete process.env.STRATOSORT_LLAMA_SERVER_PATH;

      const asset = await _getAssetConfig();

      expect(asset.assetName).toMatch(/win-vulkan/i);
    });

    test('selects Linux Vulkan runtime when Vulkan GPU is detected', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      Object.defineProperty(process, 'arch', { value: 'x64' });
      delete process.env.STRATOSORT_LLM_GPU_BACKEND;

      execFile.mockImplementation((cmd, args, opts, cb) => {
        const callback = typeof opts === 'function' ? opts : cb;
        if (cmd === 'nvidia-smi.exe' || cmd === 'nvidia-smi') {
          callback(new Error('not found'), '', '');
          return;
        }
        if (cmd === 'lspci') {
          callback(null, {
            stdout: '00:02.0 VGA compatible controller: Intel Arc Graphics',
            stderr: ''
          });
          return;
        }
        callback(new Error(`Unexpected command: ${cmd}`), '', '');
      });

      const asset = await _getAssetConfig();
      expect(asset.assetName).toMatch(/ubuntu-vulkan-x64/i);
    });

    test('keeps Linux CPU runtime when detection resolves to CPU', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      Object.defineProperty(process, 'arch', { value: 'x64' });
      delete process.env.STRATOSORT_LLM_GPU_BACKEND;

      execFile.mockImplementation((cmd, args, opts, cb) => {
        const callback = typeof opts === 'function' ? opts : cb;
        if (cmd === 'nvidia-smi.exe' || cmd === 'nvidia-smi' || cmd === 'lspci') {
          callback(new Error('not found'), '', '');
          return;
        }
        callback(new Error(`Unexpected command: ${cmd}`), '', '');
      });

      const asset = await _getAssetConfig();
      expect(asset.assetName).toMatch(/ubuntu-x64\.tar\.gz/i);
    });

    test('selects Linux arm64 Vulkan runtime when Vulkan GPU is detected', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      Object.defineProperty(process, 'arch', { value: 'arm64' });
      delete process.env.STRATOSORT_LLM_GPU_BACKEND;

      execFile.mockImplementation((cmd, args, opts, cb) => {
        const callback = typeof opts === 'function' ? opts : cb;
        if (cmd === 'nvidia-smi.exe' || cmd === 'nvidia-smi') {
          callback(new Error('not found'), '', '');
          return;
        }
        if (cmd === 'lspci') {
          callback(null, {
            stdout: '00:02.0 VGA compatible controller: Intel Arc Graphics',
            stderr: ''
          });
          return;
        }
        callback(new Error(`Unexpected command: ${cmd}`), '', '');
      });

      const asset = await _getAssetConfig();
      expect(asset.assetName).toMatch(/ubuntu-vulkan-arm64/i);
    });

    test('keeps Linux arm64 CPU runtime when detection resolves to CPU', async () => {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      Object.defineProperty(process, 'arch', { value: 'arm64' });
      delete process.env.STRATOSORT_LLM_GPU_BACKEND;

      execFile.mockImplementation((cmd, args, opts, cb) => {
        const callback = typeof opts === 'function' ? opts : cb;
        if (cmd === 'nvidia-smi.exe' || cmd === 'nvidia-smi' || cmd === 'lspci') {
          callback(new Error('not found'), '', '');
          return;
        }
        callback(new Error(`Unexpected command: ${cmd}`), '', '');
      });

      const asset = await _getAssetConfig();
      expect(asset.assetName).toMatch(/ubuntu-arm64\.tar\.gz/i);
      expect(asset.assetName).not.toMatch(/vulkan/i);
    });
  });
});
