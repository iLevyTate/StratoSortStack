/**
 * Tests for Window IPC Handlers
 * Tests window minimize, maximize, close operations for custom title bar
 */

// Mock logger
jest.mock('../src/shared/logger', () => {
  const logger = {
    setContext: jest.fn(),
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn()
  };
  return { logger, createLogger: jest.fn(() => logger) };
});

// Mock ipcWrappers
jest.mock('../src/main/ipc/ipcWrappers', () => ({
  createHandler: jest.fn(({ handler }) => handler),
  safeHandle: (ipcMain, channel, handler) => {
    ipcMain.handle(channel, handler);
  }
}));

jest.mock('electron', () => ({
  app: {
    getPath: jest.fn(() => '/mock-user-data')
  }
}));

jest.mock('../src/shared/atomicFileOperations', () => ({
  backupAndReplace: jest.fn().mockResolvedValue({ success: true })
}));

describe('Window IPC Handlers', () => {
  let registerWindowIpc;
  let mockIpcMain;
  let mockWindow;
  let mockGetMainWindow;
  let mockLogger;
  let handlers;

  const IPC_CHANNELS = {
    WINDOW: {
      MINIMIZE: 'window:minimize',
      TOGGLE_MAXIMIZE: 'window:toggle-maximize',
      IS_MAXIMIZED: 'window:is-maximized',
      CLOSE: 'window:close',
      SET_THEME_BACKGROUND: 'window:set-theme-background'
    }
  };

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();

    handlers = {};

    mockIpcMain = {
      handle: jest.fn((channel, handler) => {
        handlers[channel] = handler;
      })
    };

    mockWindow = {
      minimize: jest.fn(),
      maximize: jest.fn(),
      unmaximize: jest.fn(),
      isMaximized: jest.fn(() => false),
      close: jest.fn(),
      isDestroyed: jest.fn(() => false)
    };

    mockGetMainWindow = jest.fn(() => mockWindow);

    mockLogger = {
      info: jest.fn(),
      debug: jest.fn(),
      warn: jest.fn(),
      error: jest.fn()
    };

    registerWindowIpc = require('../src/main/ipc/window');
  });

  describe('registerWindowIpc', () => {
    test('registers all window handlers', () => {
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });

      expect(mockIpcMain.handle).toHaveBeenCalledWith(
        IPC_CHANNELS.WINDOW.MINIMIZE,
        expect.any(Function)
      );
      expect(mockIpcMain.handle).toHaveBeenCalledWith(
        IPC_CHANNELS.WINDOW.TOGGLE_MAXIMIZE,
        expect.any(Function)
      );
      expect(mockIpcMain.handle).toHaveBeenCalledWith(
        IPC_CHANNELS.WINDOW.IS_MAXIMIZED,
        expect.any(Function)
      );
      expect(mockIpcMain.handle).toHaveBeenCalledWith(
        IPC_CHANNELS.WINDOW.CLOSE,
        expect.any(Function)
      );
      expect(mockIpcMain.handle).toHaveBeenCalledWith(
        IPC_CHANNELS.WINDOW.SET_THEME_BACKGROUND,
        expect.any(Function)
      );
    });
  });

  describe('WINDOW.SET_THEME_BACKGROUND handler (U-002)', () => {
    beforeEach(() => {
      mockWindow.setBackgroundColor = jest.fn();
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });
    });

    test('applies the mapped surface live and persists the theme', async () => {
      const { backupAndReplace } = require('../src/shared/atomicFileOperations');
      const handler = handlers[IPC_CHANNELS.WINDOW.SET_THEME_BACKGROUND];

      const result = await handler({}, 'light');

      expect(result).toBe(true);
      expect(mockWindow.setBackgroundColor).toHaveBeenCalledWith('#eef2f6');
      expect(backupAndReplace).toHaveBeenCalledWith(
        expect.stringContaining('theme-background.json'),
        JSON.stringify({ theme: 'light' })
      );
    });

    test('still persists when the window is gone; persistence failure is non-fatal', async () => {
      const { backupAndReplace } = require('../src/shared/atomicFileOperations');
      const handler = handlers[IPC_CHANNELS.WINDOW.SET_THEME_BACKGROUND];

      mockGetMainWindow.mockReturnValue(null);
      backupAndReplace.mockRejectedValueOnce(new Error('disk full'));

      const result = await handler({}, 'dark');

      expect(result).toBe(true);
      expect(mockLogger.warn).toHaveBeenCalled();
    });
  });

  // The renderer sends the theme twice within a few milliseconds at startup.
  // Two backupAndReplace transactions on the same file collided and one
  // rolled back ("Atomic write failed").
  describe('WINDOW.SET_THEME_BACKGROUND persistence is serialized', () => {
    let backupAndReplace;
    let inFlight;
    let maxInFlight;
    let releases;

    beforeEach(() => {
      mockWindow.setBackgroundColor = jest.fn();
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });
      ({ backupAndReplace } = require('../src/shared/atomicFileOperations'));
      inFlight = 0;
      maxInFlight = 0;
      releases = [];
      backupAndReplace.mockImplementation(
        () =>
          new Promise((resolve) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            releases.push(() => {
              inFlight -= 1;
              resolve({ success: true });
            });
          })
      );
    });

    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const drain = async () => {
      for (let i = 0; i < 10; i += 1) {
        await settle();
        while (releases.length) releases.shift()();
      }
    };

    test('the same theme sent twice at once is written once', async () => {
      const handler = handlers[IPC_CHANNELS.WINDOW.SET_THEME_BACKGROUND];

      const both = Promise.all([handler({}, 'dark'), handler({}, 'dark')]);
      await drain();

      expect(await both).toEqual([true, true]);
      expect(backupAndReplace).toHaveBeenCalledTimes(1);
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    test('two different themes never write at the same time and the last one wins', async () => {
      const handler = handlers[IPC_CHANNELS.WINDOW.SET_THEME_BACKGROUND];

      const both = Promise.all([handler({}, 'light'), handler({}, 'dark')]);
      await drain();
      await both;

      expect(maxInFlight).toBe(1);
      const written = backupAndReplace.mock.calls.map(([, content]) => JSON.parse(content).theme);
      expect(written[written.length - 1]).toBe('dark');
      // Both windows got their live color regardless of what reached disk.
      expect(mockWindow.setBackgroundColor).toHaveBeenCalledTimes(2);
    });

    test('a failed write is retried by the next request for the same theme', async () => {
      const handler = handlers[IPC_CHANNELS.WINDOW.SET_THEME_BACKGROUND];
      backupAndReplace.mockReset();
      backupAndReplace.mockRejectedValueOnce(new Error('disk full')).mockResolvedValue({
        success: true
      });

      await handler({}, 'dark');
      await handler({}, 'dark');

      expect(mockLogger.warn).toHaveBeenCalledTimes(1);
      expect(backupAndReplace).toHaveBeenCalledTimes(2);
    });
  });

  describe('WINDOW.MINIMIZE handler', () => {
    beforeEach(() => {
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });
    });

    test('minimizes window when available', async () => {
      const handler = handlers[IPC_CHANNELS.WINDOW.MINIMIZE];

      const result = await handler();

      expect(mockWindow.minimize).toHaveBeenCalled();
      expect(result).toBe(true);
    });

    test('returns true when window is null', async () => {
      mockGetMainWindow.mockReturnValue(null);
      const handler = handlers[IPC_CHANNELS.WINDOW.MINIMIZE];

      const result = await handler();

      expect(mockWindow.minimize).not.toHaveBeenCalled();
      expect(result).toBe(true);
    });

    test('returns true when window is destroyed', async () => {
      mockWindow.isDestroyed.mockReturnValue(true);
      const handler = handlers[IPC_CHANNELS.WINDOW.MINIMIZE];

      const result = await handler();

      expect(mockWindow.minimize).not.toHaveBeenCalled();
      expect(result).toBe(true);
    });
  });

  describe('WINDOW.TOGGLE_MAXIMIZE handler', () => {
    beforeEach(() => {
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });
    });

    test('unmaximizes when window is maximized', async () => {
      mockWindow.isMaximized.mockReturnValue(true);
      const handler = handlers[IPC_CHANNELS.WINDOW.TOGGLE_MAXIMIZE];

      await handler();

      expect(mockWindow.unmaximize).toHaveBeenCalled();
      expect(mockWindow.maximize).not.toHaveBeenCalled();
    });

    test('maximizes when window is not maximized', async () => {
      mockWindow.isMaximized.mockReturnValue(false);
      const handler = handlers[IPC_CHANNELS.WINDOW.TOGGLE_MAXIMIZE];

      await handler();

      expect(mockWindow.maximize).toHaveBeenCalled();
      expect(mockWindow.unmaximize).not.toHaveBeenCalled();
    });

    test('returns final maximized state', async () => {
      mockWindow.isMaximized
        .mockReturnValueOnce(false) // Initial check
        .mockReturnValueOnce(true); // After maximize

      const handler = handlers[IPC_CHANNELS.WINDOW.TOGGLE_MAXIMIZE];

      const result = await handler();

      expect(result).toBe(true);
    });

    test('returns false when window is null', async () => {
      mockGetMainWindow.mockReturnValue(null);
      const handler = handlers[IPC_CHANNELS.WINDOW.TOGGLE_MAXIMIZE];

      const result = await handler();

      expect(result).toBe(false);
    });
  });

  describe('WINDOW.IS_MAXIMIZED handler', () => {
    beforeEach(() => {
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });
    });

    test('returns true when window is maximized', async () => {
      mockWindow.isMaximized.mockReturnValue(true);
      const handler = handlers[IPC_CHANNELS.WINDOW.IS_MAXIMIZED];

      const result = await handler();

      expect(result).toBe(true);
    });

    test('returns false when window is not maximized', async () => {
      mockWindow.isMaximized.mockReturnValue(false);
      const handler = handlers[IPC_CHANNELS.WINDOW.IS_MAXIMIZED];

      const result = await handler();

      expect(result).toBe(false);
    });

    test('returns false when window is null', async () => {
      mockGetMainWindow.mockReturnValue(null);
      const handler = handlers[IPC_CHANNELS.WINDOW.IS_MAXIMIZED];

      const result = await handler();

      expect(result).toBe(false);
    });

    test('returns false when window is destroyed', async () => {
      mockWindow.isDestroyed.mockReturnValue(true);
      const handler = handlers[IPC_CHANNELS.WINDOW.IS_MAXIMIZED];

      const result = await handler();

      expect(result).toBe(false);
    });
  });

  describe('WINDOW.CLOSE handler', () => {
    beforeEach(() => {
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });
    });

    test('closes window when available', async () => {
      const handler = handlers[IPC_CHANNELS.WINDOW.CLOSE];

      const result = await handler();

      expect(mockWindow.close).toHaveBeenCalled();
      expect(result).toBe(true);
    });

    test('handles null window gracefully', async () => {
      mockGetMainWindow.mockReturnValue(null);
      const handler = handlers[IPC_CHANNELS.WINDOW.CLOSE];

      const result = await handler();

      expect(mockWindow.close).not.toHaveBeenCalled();
      expect(result).toBe(true);
    });

    test('handles destroyed window gracefully', async () => {
      mockWindow.isDestroyed.mockReturnValue(true);
      const handler = handlers[IPC_CHANNELS.WINDOW.CLOSE];

      const result = await handler();

      expect(mockWindow.close).not.toHaveBeenCalled();
      expect(result).toBe(true);
    });
  });

  describe('window safety checks', () => {
    beforeEach(() => {
      registerWindowIpc({
        ipcMain: mockIpcMain,
        IPC_CHANNELS,
        logger: mockLogger,
        getMainWindow: mockGetMainWindow
      });
    });

    test('all handlers check if window exists', async () => {
      mockGetMainWindow.mockReturnValue(null);

      for (const channel of Object.values(IPC_CHANNELS.WINDOW)) {
        const handler = handlers[channel];
        await expect(handler()).resolves.not.toThrow();
      }
    });

    test('all handlers check if window is destroyed', async () => {
      mockWindow.isDestroyed.mockReturnValue(true);

      for (const channel of Object.values(IPC_CHANNELS.WINDOW)) {
        const handler = handlers[channel];
        await expect(handler()).resolves.not.toThrow();
      }
    });
  });
});
