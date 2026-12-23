/**
 * Tests for the GPU layer step-down in LlamaService._loadModel().
 *
 * With another app holding VRAM, the auto
 * load of a 7B Q4 text model placed 19 layers on the GPU, then every context
 * size (8192/4096/2048/1024) failed for VRAM and the fallback jumped straight
 * to gpuLayers 0. Every document then ran fully on the CPU, several times
 * slower than with a partial offload. _loadModel now halves the layer count
 * node-llama-cpp actually placed (19 -> 9 -> 4) before giving up on the GPU.
 *
 * The real _loadModel() is driven; only its collaborators and the
 * node-llama-cpp `Llama` handle are stubbed. The stubbed model reports
 * `gpuLayers` the way node-llama-cpp does: the resolved count for the load
 * (19 for an auto request on this VRAM, the requested number otherwise).
 */

jest.mock('../src/shared/logger', () => {
  const log = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
  return { createLogger: () => log, __log: log };
});

const mockFsPromises = {
  access: jest.fn().mockResolvedValue(undefined),
  stat: jest.fn().mockResolvedValue({ size: 4.4 * 1024 * 1024 * 1024 }),
  readdir: jest.fn().mockResolvedValue([]),
  readFile: jest.fn().mockResolvedValue('{}'),
  writeFile: jest.fn().mockResolvedValue(undefined),
  mkdir: jest.fn().mockResolvedValue(undefined),
  unlink: jest.fn().mockResolvedValue(undefined),
  rename: jest.fn().mockResolvedValue(undefined)
};

jest.mock('fs', () => ({
  promises: mockFsPromises,
  existsSync: jest.fn().mockReturnValue(true)
}));

const mockModelMemoryManager = {
  ensureModelLoaded: jest.fn(),
  unloadModel: jest.fn(),
  unloadAll: jest.fn().mockResolvedValue(undefined),
  acquireRef: jest.fn(),
  releaseRef: jest.fn(),
  updateModelSizeEstimate: jest.fn(),
  getMemoryStatus: jest.fn().mockReturnValue({ totalLoaded: 1 })
};

jest.mock('../src/main/services/ModelMemoryManager', () => ({
  ModelMemoryManager: jest.fn().mockImplementation(() => mockModelMemoryManager)
}));

jest.mock('../src/main/services/ModelAccessCoordinator', () => ({
  ModelAccessCoordinator: jest.fn().mockImplementation(() => ({
    acquireLoadLock: jest.fn(async () => () => {}),
    withModel: jest.fn((_modelType, fn) => fn()),
    getStatus: jest.fn(() => ({ operations: [] }))
  }))
}));

jest.mock('../src/main/services/PerformanceMetrics', () => ({
  PerformanceMetrics: jest.fn().mockImplementation(() => ({
    recordEmbedding: jest.fn(),
    recordTextGeneration: jest.fn(),
    recordModelLoad: jest.fn(),
    getMetrics: jest.fn().mockReturnValue({}),
    destroy: jest.fn()
  }))
}));

jest.mock('../src/main/services/GPUMonitor', () => ({
  GPUMonitor: jest.fn().mockImplementation(() => ({})),
  getInstance: jest.fn(() => ({}))
}));

jest.mock('../src/main/services/DegradationManager', () => ({
  DegradationManager: jest.fn().mockImplementation(() => ({
    checkSystemReadiness: jest.fn().mockResolvedValue({ ready: true, issues: [], gpuInfo: {} }),
    handleError: jest.fn().mockResolvedValue({ action: 'none' })
  }))
}));

jest.mock('../src/main/services/DegradedStateTracker', () => ({
  getInstance: jest.fn(() => ({ raise: jest.fn(), clear: jest.fn() }))
}));

jest.mock('../src/main/services/SettingsService', () => ({
  getInstance: jest.fn(() => ({
    load: jest.fn().mockResolvedValue({}),
    save: jest.fn().mockResolvedValue(undefined)
  }))
}));

jest.mock('../src/main/services/VisionService', () => ({
  getInstance: jest.fn(() => ({
    analyzeImage: jest.fn(),
    shutdown: jest.fn(),
    isIdleKeepAliveEnabled: jest.fn(() => true)
  })),
  confirmGpuBackend: jest.fn()
}));

jest.mock('../src/main/services/LlamaResilience', () => ({
  withLlamaResilience: jest.fn((fn) => fn({})),
  cleanupLlamaCircuits: jest.fn(),
  resetLlamaCircuit: jest.fn(),
  // Every error these tests throw is a VRAM error.
  shouldFallbackToCPU: jest.fn().mockReturnValue(true)
}));

jest.mock('node-llama-cpp', () => ({
  getLlama: jest.fn(),
  LlamaChatSession: jest.fn()
}));

const { LlamaService } = require('../src/main/services/LlamaService');
const { __log: mockLog } = require('../src/shared/logger');

const AUTO_LAYERS = 19;
// GPU_LAYER_MEMORY_TTL_MS in LlamaService.
const GPU_LAYER_MEMORY_TTL_MS = 10 * 60 * 1000;

/**
 * @param {{ maxContextLayers: number, autoLayers?: number }} opts
 *   maxContextLayers: the largest GPU layer count at which a context still fits.
 */
function createTestService({ maxContextLayers, autoLayers = AUTO_LAYERS }) {
  // Mutable so a test can change what fits between loads (VRAM taken or
  // freed by another app).
  const limits = { maxContextLayers };
  const service = new LlamaService();
  service._initialized = true;
  service._modelsPath = '/mock/models';
  service._selectedModels = { text: 'text.gguf', vision: 'vision.gguf', embedding: 'embed.gguf' };
  service._config = { gpuLayers: 'auto', threads: 4, contextSize: 4096 };
  service._gpuBackend = 'cuda';
  // A small GPU with a 4.4 GB model: _resolveGpuLayerStrategy answers auto.
  service._detectedGpu = { vramMB: 6144 };
  service._modelMemoryManager = mockModelMemoryManager;

  /** @type {any[]} */
  const models = [];
  service._llama = {
    loadModel: jest.fn(async (/** @type {any} */ { gpuLayers }) => {
      const realized = typeof gpuLayers === 'number' ? gpuLayers : autoLayers;
      const model = {
        gpuLayers: realized,
        createContext: jest.fn(async ({ contextSize }) => {
          if (realized > limits.maxContextLayers) {
            throw new Error(`A context size of ${contextSize} is too large for the available VRAM`);
          }
          return { contextSize, dispose: jest.fn() };
        }),
        dispose: jest.fn()
      };
      models.push(model);
      return model;
    })
  };
  return { service, models, limits };
}

/**
 * Simulate the app unloading the text model (e.g. to make room for the vision
 * runtime) and forget the load calls seen so far.
 * @param {any} service
 */
function unloadText(service) {
  service._models.text = null;
  service._contexts.text = null;
  service._llama.loadModel.mockClear();
}

/** @param {any} service */
function requestedLayers(service) {
  return service._llama.loadModel.mock.calls.map((/** @type {any[]} */ [opts]) =>
    'gpuLayers' in opts ? opts.gpuLayers : 'auto'
  );
}

describe('LlamaService._loadModel — GPU layer step-down before CPU fallback', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFsPromises.access.mockResolvedValue(undefined);
    mockFsPromises.stat.mockResolvedValue({ size: 4.4 * 1024 * 1024 * 1024 });
  });

  test('a context that does not fit at the auto layer count fits at half, without CPU', async () => {
    const { service, models } = createTestService({ maxContextLayers: 9 });

    const context = await service._loadModel('text');

    expect(context).toEqual(expect.objectContaining({ contextSize: 4096 }));
    expect(requestedLayers(service)).toEqual(['auto', 9]);
    expect(service._models.text).toBe(models[1]);
    // The failed model was released before the retry loaded another copy.
    expect(models[0].dispose).toHaveBeenCalled();
    // A partial offload is still the GPU, not a CPU fallback.
    expect([...service._cpuFallbackTypes]).toEqual([]);
    expect(service.getHealthStatus().usingCPUFallback).toBe(false);
    expect(mockLog.warn).toHaveBeenCalledWith(
      expect.stringContaining('stepping down GPU layers'),
      expect.objectContaining({ type: 'text', fromLayers: 19, toLayers: 9 })
    );
  });

  test('keeps halving (19 -> 9 -> 4) while the context still does not fit', async () => {
    const { service } = createTestService({ maxContextLayers: 4 });

    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 9, 4]);
    expect([...service._cpuFallbackTypes]).toEqual([]);
  });

  test('ends on CPU when every step-down still fails', async () => {
    const { service, models } = createTestService({ maxContextLayers: 0 });

    const context = await service._loadModel('text');

    expect(context).toEqual(expect.objectContaining({ contextSize: 4096 }));
    // Bounded: two step-downs, then CPU.
    expect(requestedLayers(service)).toEqual(['auto', 9, 4, 0]);
    for (const model of models.slice(0, 3)) {
      expect(model.dispose).toHaveBeenCalled();
    }
    expect([...service._cpuFallbackTypes]).toEqual(['text']);
    expect(service.getHealthStatus().usingCPUFallback).toBe(true);
  });

  test('goes straight to CPU when the auto load placed a single layer', async () => {
    const { service } = createTestService({ maxContextLayers: 0, autoLayers: 1 });

    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 0]);
  });

  test('a step-down reload that itself fails goes to CPU instead of repeating', async () => {
    // Without the guard, the tier-2 "max -> auto" retry fired for the
    // step-down load, but gpuLayersOverride wins over auto, so it reloaded
    // the same 9 layers a second time before reaching CPU.
    const { service } = createTestService({ maxContextLayers: 0 });
    const realLoad = service._llama.loadModel.getMockImplementation();
    service._llama.loadModel.mockImplementation(async (/** @type {any} */ opts) => {
      if (opts.gpuLayers === 9) throw new Error('Not enough VRAM to load the model');
      return realLoad(opts);
    });

    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 9, 0]);
    expect([...service._cpuFallbackTypes]).toEqual(['text']);
  });

  test('a load that fits on the first try is unchanged', async () => {
    const { service } = createTestService({ maxContextLayers: 99 });

    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto']);
    expect(service._models.text.gpuLayers).toBe(19);
  });
});

describe('LlamaService._loadModel — remembers the layer count a step-down settled on', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockFsPromises.access.mockResolvedValue(undefined);
    mockFsPromises.stat.mockResolvedValue({ size: 4.4 * 1024 * 1024 * 1024 });
  });

  test('a reload after a step-down to 9 requests 9 directly, with no auto attempt', async () => {
    const { service } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual(['auto', 9]);

    unloadText(service);
    const context = await service._loadModel('text');

    expect(requestedLayers(service)).toEqual([9]);
    expect(context).toEqual(expect.objectContaining({ contextSize: 4096 }));
    expect(service._models.text.gpuLayers).toBe(9);
    expect([...service._cpuFallbackTypes]).toEqual([]);
  });

  test('remembers the second step-down too (19 -> 9 -> 4, then 4 directly)', async () => {
    const { service } = createTestService({ maxContextLayers: 4 });
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual(['auto', 9, 4]);

    unloadText(service);
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual([4]);
  });

  test('a CPU fallback is not remembered: the next reload tries the GPU again', async () => {
    const { service, limits } = createTestService({ maxContextLayers: 0 });
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual(['auto', 9, 4, 0]);
    expect([...service._cpuFallbackTypes]).toEqual(['text']);

    // The other app has released its VRAM since.
    unloadText(service);
    limits.maxContextLayers = 99;
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto']);
    expect(service._models.text.gpuLayers).toBe(19);
    expect([...service._cpuFallbackTypes]).toEqual([]);
  });

  test('a CPU fallback after a remembered count clears the memory', async () => {
    const { service, limits } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    limits.maxContextLayers = 0;
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual([9, 'auto', 9, 4, 0]);

    unloadText(service);
    limits.maxContextLayers = 9;
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual(['auto', 9]);
  });

  test('a remembered count is used again within the time limit', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(1_000_000);
      const { service } = createTestService({ maxContextLayers: 9 });
      await service._loadModel('text');

      unloadText(service);
      nowSpy.mockReturnValue(1_000_000 + GPU_LAYER_MEMORY_TTL_MS - 1);
      await service._loadModel('text');

      expect(requestedLayers(service)).toEqual([9]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('after the time limit the reload starts from auto and re-records', async () => {
    const nowSpy = jest.spyOn(Date, 'now');
    try {
      nowSpy.mockReturnValue(1_000_000);
      const { service } = createTestService({ maxContextLayers: 9 });
      await service._loadModel('text');

      unloadText(service);
      const expiredAt = 1_000_000 + GPU_LAYER_MEMORY_TTL_MS;
      nowSpy.mockReturnValue(expiredAt);
      await service._loadModel('text');
      expect(requestedLayers(service)).toEqual(['auto', 9]);

      // The step-down just now recorded a fresh entry with a new time limit.
      unloadText(service);
      nowSpy.mockReturnValue(expiredAt + GPU_LAYER_MEMORY_TTL_MS - 1);
      await service._loadModel('text');
      expect(requestedLayers(service)).toEqual([9]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  test('a load that fit on the first try leaves nothing to remember', async () => {
    const { service } = createTestService({ maxContextLayers: 99 });
    await service._loadModel('text');

    unloadText(service);
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto']);
  });

  test('a different model file starts from auto', async () => {
    const { service } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    service._selectedModels.text = 'other-text.gguf';
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 9]);
  });

  test('the same file name with a different size (replaced file) starts from auto', async () => {
    const { service } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    mockFsPromises.stat.mockResolvedValue({ size: 4.1 * 1024 * 1024 * 1024 });
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 9]);
  });

  test('a change in detected GPU VRAM starts from auto', async () => {
    const { service } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    // Still tight for a 4.4 GB model, so the strategy still answers auto.
    service._detectedGpu = { vramMB: 6000 };
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 9]);
  });

  test('a change in the configured context size starts from auto', async () => {
    const { service } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    service._config.contextSize = 2048;
    service._preferredContextSize.text = null;
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 9]);
  });

  test('a context that no longer fits at the remembered count goes back through auto and step-down', async () => {
    const { service, models, limits } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    limits.maxContextLayers = 4;
    const before = models.length;
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual([9, 'auto', 9, 4]);
    // The failed remembered load was released before the retry.
    expect(models[before].dispose).toHaveBeenCalled();
    expect(mockLog.warn).toHaveBeenCalledWith(
      expect.stringContaining('remembered GPU layer count'),
      expect.objectContaining({ type: 'text', layers: 9 })
    );

    // The new outcome replaces the old one.
    unloadText(service);
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual([4]);
  });

  test('a model load that fails at the remembered count goes back through the normal path', async () => {
    const { service, limits } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    limits.maxContextLayers = 4;
    const realLoad = service._llama.loadModel.getMockImplementation();
    let failNine = true;
    service._llama.loadModel.mockImplementation(async (/** @type {any} */ opts) => {
      if (failNine && opts.gpuLayers === 9) {
        failNine = false;
        throw new Error('Not enough VRAM to load the model');
      }
      return realLoad(opts);
    });
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual([9, 'auto', 9, 4]);
  });

  test('an explicit GPU layer setting overrides the memory and clears it', async () => {
    const { service, limits } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    limits.maxContextLayers = 99;
    service._config.gpuLayers = 12;
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual([12]);

    // Back to auto: the old memory must not come back.
    unloadText(service);
    limits.maxContextLayers = 9;
    service._config.gpuLayers = 'auto';
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual(['auto', 9]);
  });

  test('changing the GPU layer setting through updateConfig clears the memory', async () => {
    const { service } = createTestService({ maxContextLayers: 9 });
    service._configLoaded = true;
    await service._loadModel('text');

    // -1 is "auto" in settings: still not an explicit count.
    await service.updateConfig({ gpuLayers: -1 }, { skipSave: true });
    unloadText(service);
    await service._loadModel('text');

    expect(requestedLayers(service)).toEqual(['auto', 9]);
  });

  test('an explicit override from a caller neither uses nor replaces the memory', async () => {
    const { service } = createTestService({ maxContextLayers: 9 });
    await service._loadModel('text');

    unloadText(service);
    // The GPU-crash recovery path reloads on CPU on purpose.
    await service._loadModel('text', { gpuLayersOverride: 0 });
    expect(requestedLayers(service)).toEqual([0]);

    unloadText(service);
    await service._loadModel('text');
    expect(requestedLayers(service)).toEqual([9]);
  });
});
