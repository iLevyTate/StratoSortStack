'use strict';

jest.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: jest.fn(() => true),
    encryptString: jest.fn((s) => Buffer.from(`enc:${s}`)),
    decryptString: jest.fn((b) => b.toString().replace(/^enc:/, ''))
  },
  app: { getPath: jest.fn(() => '/tmp/userData') }
}));

jest.mock('node:fs', () => {
  const real = jest.requireActual('node:fs');
  // Path-keyed in-memory FS. The service writes via open()/handle.writeFile/
  // sync/close then rename(), and reads both the token and its marker.
  const files = new Map();
  const enoent = () => {
    const e = new Error('ENOENT');
    e.code = 'ENOENT';
    throw e;
  };
  return {
    ...real,
    promises: {
      ...real.promises,
      mkdir: jest.fn(async () => undefined),
      open: jest.fn(async (p) => ({
        writeFile: jest.fn(async (data) => {
          files.set(p, Buffer.isBuffer(data) ? data : Buffer.from(data));
        }),
        sync: jest.fn(async () => undefined),
        close: jest.fn(async () => undefined)
      })),
      readFile: jest.fn(async (p) => (files.has(p) ? files.get(p) : enoent())),
      writeFile: jest.fn(async (p, data) => {
        files.set(p, Buffer.isBuffer(data) ? data : Buffer.from(data));
      }),
      rename: jest.fn(async (oldPath, newPath) => {
        if (!files.has(oldPath)) enoent();
        files.set(newPath, files.get(oldPath));
        files.delete(oldPath);
      }),
      unlink: jest.fn(async (p) => {
        files.delete(p);
      }),
      chmod: jest.fn(async () => undefined)
    },
    __files: files
  };
});

jest.mock('../../../src/main/transports/mcp', () => ({
  createMcpServer: jest.fn(async () => ({
    port: 53827,
    toolNames: [
      'list_smart_folders',
      'get_document_summary',
      'search_documents',
      'chat_with_documents'
    ],
    closeAllSessions: jest.fn(async () => undefined),
    close: jest.fn()
  }))
}));

const path = require('node:path');
const fs = require('node:fs');
const { safeStorage } = require('electron');
const { createMcpServer } = require('../../../src/main/transports/mcp');
const {
  McpServerLifecycleService,
  DEFAULT_MCP_PORT,
  RANDOM_PORT_MIN,
  RANDOM_PORT_MAX
} = require('../../../src/main/services/McpServerLifecycleService');

const TOKEN_FILE = path.join('/tmp/userData', 'mcp-token.bin');
const MARKER_FILE = path.join('/tmp/userData', 'mcp-token.enc');
const PORT_FILE = path.join('/tmp/userData', 'mcp-port.json');
const HEX_64 = /^[0-9a-f]{64}$/;

const readMarker = () => JSON.parse(fs.__files.get(MARKER_FILE).toString('utf8')).encryption;

describe('McpServerLifecycleService', () => {
  let svc;
  beforeEach(() => {
    fs.__files.clear();
    safeStorage.isEncryptionAvailable.mockReturnValue(true);
    safeStorage.decryptString.mockImplementation((b) => b.toString().replace(/^enc:/, ''));
    svc = new McpServerLifecycleService({ services: {}, settings: { mcp: { enabled: false } } });
  });

  test('starts in stopped state', () => {
    expect(svc.status()).toEqual({
      status: 'stopped',
      port: null,
      enabled: false,
      notice: null
    });
  });

  test('generates a 64-char hex token on first enable()', async () => {
    const result = await svc.enable();
    expect(result.token).toMatch(HEX_64);
    expect(result.port).toBe(53827);
    expect(svc.status().status).toBe('running');
  });

  test('reuses existing token across enable/disable cycles', async () => {
    const a = await svc.enable();
    await svc.disable();
    const b = await svc.enable();
    expect(b.token).toBe(a.token);
  });

  test('rotateToken changes token and emits STATUS_CHANGED', async () => {
    await svc.enable();
    const before = svc._token;
    const events = [];
    svc.on('status-changed', (s) => events.push(s));
    const after = await svc.rotateToken();
    expect(after.token).not.toBe(before);
    expect(events.length).toBeGreaterThan(0);
  });

  test('rotateToken closes every live session once the new token is live', async () => {
    await svc.enable();
    const handle = svc._httpHandle;
    let tokenWhenClosed = null;
    handle.closeAllSessions.mockImplementationOnce(async () => {
      tokenWhenClosed = svc._token;
    });
    const { token } = await svc.rotateToken();
    expect(handle.closeAllSessions).toHaveBeenCalledTimes(1);
    expect(tokenWhenClosed).toBe(token);
  });

  test('rotateToken waits for an in-flight lifecycle op (same mutex)', async () => {
    await svc.enable();
    const order = [];
    let release;
    const gate = new Promise((r) => (release = r));
    const blocker = svc._runLifecycle(async () => {
      await gate;
      order.push('blocker');
    });
    const rotation = svc.rotateToken().then(() => order.push('rotate'));
    await Promise.resolve();
    expect(order).toEqual([]);
    release();
    await Promise.all([blocker, rotation]);
    expect(order).toEqual(['blocker', 'rotate']);
  });

  test('a failed session close after rotation keeps the new token', async () => {
    await svc.enable();
    svc._httpHandle.closeAllSessions.mockRejectedValueOnce(new Error('boom'));
    const { token } = await svc.rotateToken();
    expect(svc._token).toBe(token);
  });

  test('disable surfaces close() errors so renderer state reflects actual transport state', async () => {
    // Per audit L1: disable() previously set _status='stopped' regardless of
    // whether httpHandle.close() succeeded — a close failure left the port
    // potentially still bound while the UI showed a clean stop. The fix
    // surfaces the close error and marks status='error'.
    await svc.enable();
    const close = svc._httpHandle.close;
    close.mockRejectedValueOnce(new Error('close failed'));
    await expect(svc.disable()).rejects.toThrow('close failed');
    expect(close).toHaveBeenCalled();
    expect(svc.status().status).toBe('error');
    expect(svc.status().port).toBeNull();
  });

  test('disable transitions to stopped on a clean close', async () => {
    await svc.enable();
    await expect(svc.disable()).resolves.toBeUndefined();
    expect(svc.status().status).toBe('stopped');
    expect(svc.status().port).toBeNull();
  });

  // M2: a close() that never settles must not wedge the lifecycle mutex.
  test('disable() times out a hung close() and a later enable() still runs', async () => {
    jest.useFakeTimers();
    try {
      await svc.enable();
      svc._httpHandle.close.mockReturnValueOnce(new Promise(() => {}));
      const rejection = expect(svc.disable()).rejects.toThrow(/timed out/);
      await jest.advanceTimersByTimeAsync(10_000);
      await rejection;
      expect(svc.status().status).toBe('error');

      await expect(svc.enable()).resolves.toMatchObject({ port: 53827 });
      expect(svc.status().status).toBe('running');
    } finally {
      jest.useRealTimers();
    }
  });

  describe('token persistence across encryption-availability flips (M3)', () => {
    test('records the write mode in a sidecar marker', async () => {
      await svc.enable();
      expect(readMarker()).toBe('safeStorage');
      expect(fs.__files.get(TOKEN_FILE).toString()).toMatch(/^enc:/);
    });

    test('plaintext token survives encryption becoming available and is upgraded', async () => {
      safeStorage.isEncryptionAvailable.mockReturnValue(false);
      const { token } = await svc.enable();
      expect(readMarker()).toBe('plaintext');
      await svc.disable();

      safeStorage.isEncryptionAvailable.mockReturnValue(true);
      safeStorage.decryptString.mockImplementation(() => {
        throw new Error('Error while decrypting the ciphertext');
      });
      const result = await svc.enable();
      expect(result.token).toBe(token);
      expect(result.token).toMatch(HEX_64);
      expect(readMarker()).toBe('safeStorage');
      expect(fs.__files.get(TOKEN_FILE).toString()).toBe(`enc:${token}`);
    });

    test('encrypted token with safeStorage now unavailable is regenerated, not returned as ciphertext', async () => {
      const { token } = await svc.enable();
      expect(readMarker()).toBe('safeStorage');
      await svc.disable();

      safeStorage.isEncryptionAvailable.mockReturnValue(false);
      const result = await svc.enable();
      expect(result.token).not.toBe(token);
      expect(result.token).toMatch(HEX_64);
      expect(readMarker()).toBe('plaintext');
      expect(svc.status().status).toBe('running');
    });

    test('legacy token without a marker that fails to decrypt is regenerated', async () => {
      fs.__files.set(TOKEN_FILE, Buffer.from('opaque-ciphertext'));
      safeStorage.decryptString.mockImplementation(() => {
        throw new Error('Error while decrypting the ciphertext');
      });
      const result = await svc.enable();
      expect(result.token).toMatch(HEX_64);
      expect(readMarker()).toBe('safeStorage');
    });

    test('legacy plaintext token without a marker is still honoured', async () => {
      const legacy = 'b'.repeat(64);
      safeStorage.isEncryptionAvailable.mockReturnValue(false);
      fs.__files.set(TOKEN_FILE, Buffer.from(legacy, 'utf8'));
      const result = await svc.enable();
      expect(result.token).toBe(legacy);
    });
  });

  describe('port chosen once per install; a taken port never moves silently', () => {
    const defaultImpl = createMcpServer.getMockImplementation();
    // Ports "another program" holds. Any other port binds.
    let taken;
    const readSavedPort = () => JSON.parse(fs.__files.get(PORT_FILE).toString('utf8')).port;
    const requestedPorts = () => createMcpServer.mock.calls.map(([args]) => args.port);
    const inRandomRange = (port) => port >= RANDOM_PORT_MIN && port <= RANDOM_PORT_MAX;

    beforeEach(() => {
      taken = new Set();
      createMcpServer.mockClear();
      createMcpServer.mockImplementation(async ({ port }) => {
        if (taken.has(port)) {
          throw Object.assign(new Error(`listen EADDRINUSE 127.0.0.1:${port}`), {
            code: 'EADDRINUSE'
          });
        }
        return {
          port,
          toolNames: [],
          closeAllSessions: jest.fn(async () => undefined),
          close: jest.fn()
        };
      });
    });
    afterEach(() => {
      createMcpServer.mockImplementation(defaultImpl);
      delete process.env.STRATOSORT_MCP_PORT;
    });

    test('a new install picks a random high port, saves it and keeps it', async () => {
      const { port } = await svc.enable();
      expect(inRandomRange(port)).toBe(true);
      expect(readSavedPort()).toBe(port);
      await svc.disable();

      const again = await svc.enable();
      expect(again.port).toBe(port);
      expect(svc.status().notice).toBeNull();
    });

    test('an install whose token predates the saved port keeps the old default port', async () => {
      const legacy = 'c'.repeat(64);
      fs.__files.set(TOKEN_FILE, Buffer.from(`enc:${legacy}`));
      const { port, token } = await svc.enable();
      expect(port).toBe(DEFAULT_MCP_PORT);
      expect(token).toBe(legacy);
      expect(readSavedPort()).toBe(DEFAULT_MCP_PORT);
    });

    test('a saved port another program holds: token replaced, server moved, notice set', async () => {
      const { token: before, port: savedPort } = await svc.enable();
      await svc.disable();
      taken.add(savedPort);
      const events = [];
      svc.on('status-changed', (s) => events.push(s));

      const { token: after, port: newPort } = await svc.enable();

      expect(after).not.toBe(before);
      expect(after).toMatch(HEX_64);
      // The replacement is durable, so a restart doesn't bring the old one back.
      expect(fs.__files.get(TOKEN_FILE).toString()).toBe(`enc:${after}`);
      expect(newPort).not.toBe(savedPort);
      expect(inRandomRange(newPort)).toBe(true);
      expect(readSavedPort()).toBe(newPort);
      const { notice } = svc.status();
      expect(notice).toContain(`Port ${savedPort} was in use by another program`);
      expect(notice).toContain(`port ${newPort}`);
      expect(notice).toMatch(/new access token/);
      expect(events.at(-1)).toMatchObject({ status: 'running', port: newPort, notice });
    });

    test('the legacy default port being taken also replaces the token', async () => {
      const legacy = 'c'.repeat(64);
      fs.__files.set(TOKEN_FILE, Buffer.from(`enc:${legacy}`));
      taken.add(DEFAULT_MCP_PORT);
      const { token, port } = await svc.enable();
      expect(token).not.toBe(legacy);
      expect(port).not.toBe(DEFAULT_MCP_PORT);
      expect(svc.status().notice).toContain(`Port ${DEFAULT_MCP_PORT}`);
    });

    test('a new install whose first random port is taken just tries another, no notice', async () => {
      let first = true;
      createMcpServer.mockImplementation(async ({ port }) => {
        if (first) {
          first = false;
          throw Object.assign(new Error('listen EACCES'), { code: 'EACCES' });
        }
        return { port, toolNames: [], close: jest.fn() };
      });
      const { port } = await svc.enable();
      expect(createMcpServer).toHaveBeenCalledTimes(2);
      expect(inRandomRange(port)).toBe(true);
      expect(readSavedPort()).toBe(port);
      expect(svc.status().notice).toBeNull();
    });

    test('other bind errors fail the start without replacing the token', async () => {
      const { token } = await svc.enable();
      await svc.disable();
      createMcpServer.mockImplementation(async () => {
        throw Object.assign(new Error('listen EADDRNOTAVAIL'), { code: 'EADDRNOTAVAIL' });
      });
      await expect(svc.enable()).rejects.toMatchObject({ code: 'EADDRNOTAVAIL' });
      expect(svc._token).toBe(token);
      expect(svc.status()).toMatchObject({ status: 'error', notice: null });
    });

    test('STRATOSORT_MCP_PORT overrides the saved port and is not saved', async () => {
      const { port: savedPort } = await svc.enable();
      await svc.disable();
      process.env.STRATOSORT_MCP_PORT = '40111';
      const { port } = await svc.enable();
      expect(port).toBe(40111);
      expect(readSavedPort()).toBe(savedPort);
    });

    test('turning the server off clears the notice', async () => {
      const { port } = await svc.enable();
      await svc.disable();
      taken.add(port);
      await svc.enable();
      expect(svc.status().notice).not.toBeNull();
      // Quitting the app keeps it; the user's own untick clears it.
      await svc.disable();
      expect(svc.status().notice).not.toBeNull();
      await svc.disable({ remember: true });
      expect(svc.status().notice).toBeNull();
    });

    test('a damaged port file is ignored', async () => {
      fs.__files.set(PORT_FILE, Buffer.from('{not json'));
      const { port } = await svc.enable();
      expect(inRandomRange(port)).toBe(true);
      expect(readSavedPort()).toBe(port);
    });
  });
});
