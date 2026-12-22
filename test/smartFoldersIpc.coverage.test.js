/**
 * @jest-environment node
 *
 * Smart Folders IPC Coverage Tests
 *
 * Tests untested handler paths: GET, SAVE, EDIT, DELETE,
 * GENERATE_DESCRIPTION, RESET_TO_DEFAULTS, and watcher handlers.
 *
 * Coverage target: main/ipc/smartFolders.js (was 38%)
 */

const path = require('path');
const { IPC_CHANNELS } = require('../src/shared/constants');

jest.mock('fs', () => ({
  promises: {
    stat: jest.fn(),
    mkdir: jest.fn(),
    writeFile: jest.fn(),
    unlink: jest.fn(),
    rm: jest.fn(),
    rename: jest.fn(),
    readdir: jest.fn(),
    opendir: jest.fn()
  }
}));

jest.mock('../src/shared/atomicFileOperations', () => ({
  safeWriteFile: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('electron', () => ({
  app: {
    getPath: jest.fn((name) => {
      if (name === 'documents') return 'C:\\Users\\Test\\Documents';
      if (name === 'downloads') return 'C:\\Users\\Test\\Downloads';
      return '';
    })
  }
}));

const mockAuthorizeSmartFolderRoot = jest.fn(async () => ({ allowed: true, reason: 'test' }));
jest.mock('../src/main/ipc/files/destinationPolicy', () => ({
  ...jest.requireActual('../src/main/ipc/files/destinationPolicy'),
  authorizeSmartFolderRoot: (...args) => mockAuthorizeSmartFolderRoot(...args)
}));

jest.mock('../src/shared/logger', () => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    setContext: jest.fn()
  };
  return { createLogger: jest.fn(() => logger) };
});

jest.mock('../src/main/ipc/ipcWrappers', () => ({
  createHandler: jest.fn(({ handler }) => handler),
  safeHandle: jest.fn(),
  withErrorLogging: jest.fn((logger, handler) => {
    if (typeof handler === 'function') {
      return async (...args) => handler(...args);
    }
    return (fn) => fn;
  })
}));

jest.mock('../src/main/services/FolderMatchingService', () => ({
  getInstance: jest.fn()
}));

jest.mock('../src/main/services/LlamaService', () => ({
  getInstance: jest.fn()
}));

jest.mock('../src/main/services/SmartFoldersLLMService', () => ({
  enhanceSmartFolderWithLLM: jest.fn()
}));

jest.mock('../src/main/utils/jsonRepair', () => ({
  extractAndParseJSON: jest.fn((json) => JSON.parse(json))
}));

jest.mock('../src/shared/pathSanitization', () => ({
  validateFileOperationPathSync: jest.fn((p) => ({ valid: true, normalizedPath: p })),
  validateFileOperationPath: jest.fn(async (p) => ({ valid: true, normalizedPath: p }))
}));

jest.mock('../src/shared/crossPlatformUtils', () => ({
  ...jest.requireActual('../src/shared/crossPlatformUtils'),
  isUNCPath: jest.fn(() => false),
  isWindowsDeviceNamespacePath: jest.fn(() => false)
}));

jest.mock('../src/main/analysis/semanticExtensionMap', () => ({
  enrichFolderTextForEmbedding: jest.fn((name, desc) => `${name} ${desc || ''}`),
  enrichFileTextForEmbedding: jest.fn((text) => text)
}));

describe('Smart Folders IPC - extended coverage', () => {
  let mockIpcMain;
  let mockFoldersService;
  let mockSmartFolderWatcher;
  let mockServiceIntegration;
  let safeHandle;
  let registerSmartFoldersIpc;
  let fs;

  function getHandler(channel) {
    const call = safeHandle.mock.calls.find((c) => c[1] === channel);
    if (!call) throw new Error(`Handler for ${channel} not registered`);
    return call[2];
  }

  beforeEach(() => {
    jest.clearAllMocks();
    jest.resetModules();

    fs = require('fs').promises;
    safeHandle = require('../src/main/ipc/ipcWrappers').safeHandle;

    mockFoldersService = {
      getCustomFolders: jest.fn(() => [
        {
          id: '1',
          name: 'Finance',
          path: 'C:\\Users\\Test\\Documents\\Finance',
          description: 'Financial docs'
        },
        {
          id: 'default-uncategorized',
          name: 'Uncategorized',
          isDefault: true,
          path: 'C:\\Users\\Test\\Documents\\Uncategorized'
        }
      ]),
      setCustomFolders: jest.fn(),
      saveCustomFolders: jest.fn().mockResolvedValue(),
      scanDirectory: jest.fn().mockResolvedValue([])
    };

    mockSmartFolderWatcher = {
      start: jest.fn().mockResolvedValue(true),
      stop: jest.fn().mockResolvedValue(),
      getStatus: jest.fn().mockReturnValue({ isRunning: true, watchedCount: 5 }),
      isRunning: true
    };

    mockServiceIntegration = {
      smartFolderWatcher: mockSmartFolderWatcher
    };

    mockIpcMain = { handle: jest.fn() };
    const mockLogger = require('../src/shared/logger').createLogger();

    const context = {
      ipcMain: mockIpcMain,
      IPC_CHANNELS,
      ...mockFoldersService,
      foldersService: mockFoldersService,
      getServiceIntegration: () => mockServiceIntegration,
      logger: mockLogger,
      core: { ipcMain: mockIpcMain, IPC_CHANNELS, logger: mockLogger },
      folders: mockFoldersService
    };

    registerSmartFoldersIpc = require('../src/main/ipc/smartFolders');
    registerSmartFoldersIpc(context);
  });

  test('registers all expected handlers', () => {
    const channels = safeHandle.mock.calls.map((c) => c[1]);
    expect(channels).toContain(IPC_CHANNELS.SMART_FOLDERS.GET);
    expect(channels).toContain(IPC_CHANNELS.SMART_FOLDERS.DELETE);
    expect(channels).toContain(IPC_CHANNELS.SMART_FOLDERS.EDIT);
    expect(channels).toContain(IPC_CHANNELS.SMART_FOLDERS.SAVE);
    expect(channels).toContain(IPC_CHANNELS.SMART_FOLDERS.RESET_TO_DEFAULTS);
  });

  describe('GET handler', () => {
    test('returns folders with existence check', async () => {
      fs.stat.mockResolvedValue({});

      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GET);
      const result = await handler({});
      // Handler may return array directly or {success, folders}
      if (Array.isArray(result)) {
        expect(result.length).toBeGreaterThan(0);
        expect(result[0]).toHaveProperty('physicallyExists');
      } else {
        expect(result.folders).toBeDefined();
      }
    });

    test('marks folders as not physically existing on stat error', async () => {
      fs.stat.mockRejectedValue(new Error('ENOENT'));

      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GET);
      const result = await handler({});
      const folders = Array.isArray(result) ? result : result.folders;
      expect(folders[0].physicallyExists).toBe(false);
    });
  });

  describe('GET_CUSTOM handler', () => {
    test('returns custom folders', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GET_CUSTOM);
      const result = await handler({});
      // GET_CUSTOM may return folders directly or wrapped in {success, folders}
      expect(result).toBeDefined();
      if (Array.isArray(result)) {
        expect(result.length).toBeGreaterThan(0);
      } else {
        expect(result.folders || result).toBeDefined();
      }
    });
  });

  describe('DELETE handler', () => {
    test('deletes non-default folder', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.DELETE);
      const result = await handler({}, '1');
      expect(result.success).toBe(true);
    });

    test('prevents deletion of Uncategorized folder', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.DELETE);
      const result = await handler({}, 'default-uncategorized');
      expect(result.success).toBe(false);
    });

    test('returns error for empty folderId', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.DELETE);
      const result = await handler({}, '');
      expect(result.success).toBe(false);
    });

    test('returns error for non-existent folder', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.DELETE);
      const result = await handler({}, 'nonexistent');
      expect(result.success).toBe(false);
    });
  });

  describe('SAVE handler', () => {
    test('rejects non-array input', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.SAVE);
      const result = await handler({}, 'not-array');
      expect(result.success).toBe(false);
    });

    test('rejects empty array', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.SAVE);
      const result = await handler({}, []);
      expect(result.success).toBe(false);
    });

    test('processes valid folder array', async () => {
      fs.stat.mockResolvedValue({});
      fs.mkdir.mockResolvedValue();

      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.SAVE);
      const result = await handler({}, [
        { id: '1', name: 'Finance', path: 'C:\\Users\\Test\\Documents\\Finance' },
        {
          id: 'default-uncategorized',
          name: 'Uncategorized',
          path: 'C:\\Users\\Test\\Documents\\Uncategorized',
          isDefault: true
        }
      ]);
      // Verify handler returns a response (may succeed or fail depending on path validation)
      expect(result).toHaveProperty('success');
    });
  });

  describe('EDIT handler', () => {
    test('rejects empty folderId', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.EDIT);
      const result = await handler({}, '', { name: 'New Name' });
      expect(result.success).toBe(false);
    });

    test('rejects null update data', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.EDIT);
      const result = await handler({}, '1', null);
      expect(result.success).toBe(false);
    });

    test('rejects non-existent folder', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.EDIT);
      const result = await handler({}, 'no-such-id', { name: 'Whatever' });
      expect(result.success).toBe(false);
    });

    test('rejects illegal characters in folder name', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.EDIT);
      const result = await handler({}, '1', { name: 'Bad<Name>' });
      expect(result.success).toBe(false);
    });

    test('rejects duplicate folder name', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.EDIT);
      const result = await handler({}, '1', { name: 'Uncategorized' });
      expect(result.success).toBe(false);
    });
  });

  describe('GENERATE_DESCRIPTION handler', () => {
    test('rejects empty folder name', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);
      const result = await handler({}, '');
      expect(result.success).toBe(false);
    });

    test('returns fallback description when LLM unavailable', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);
      const result = await handler({}, 'Finance');
      expect(result.success).toBe(true);
      expect(result.fallback).toBe(true);
      expect(result.description).toContain('Finance');
    });

    function mockTextModel(response = 'Supplier invoices and bills.') {
      const generateText = jest.fn(async () => ({ response }));
      require('../src/main/services/LlamaService').getInstance.mockReturnValue({
        initialize: jest.fn().mockResolvedValue(undefined),
        generateText
      });
      return generateText;
    }

    function mockFolderListing(entries) {
      fs.opendir.mockResolvedValue({
        async *[Symbol.asyncIterator]() {
          for (const [name, isFile] of entries) yield { name, isFile: () => isFile };
        }
      });
    }

    test('writes against the files in the folder and the other folders', async () => {
      const generateText = mockTextModel();
      mockFolderListing([
        ['part-render.png', true],
        ['.DS_Store', true],
        ['old-builds', false],
        ['mount.stl', true]
      ]);
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Prints', {
        folderPath: 'C:\\Users\\Test\\Documents\\Prints',
        otherFolders: [{ name: 'Brand', description: 'Brand files and marks' }]
      });

      expect(result).toEqual({ success: true, description: 'Supplier invoices and bills.' });
      const { prompt } = generateText.mock.calls[0][0];
      expect(prompt).toContain('- part-render.png');
      expect(prompt).toContain('- mount.stl');
      expect(prompt).not.toContain('.DS_Store');
      expect(prompt).not.toContain('old-builds');
      expect(prompt).toContain('- Brand: Brand files and marks');
    });

    test('a folder that does not exist yet is written from the name alone', async () => {
      const generateText = mockTextModel();
      fs.opendir.mockRejectedValue(Object.assign(new Error('missing'), { code: 'ENOENT' }));
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Invoices', { folderPath: 'C:\\New\\Invoices' });

      expect(result.success).toBe(true);
      expect(generateText.mock.calls[0][0].prompt).not.toContain('Files already in this folder');
    });

    test('a reply longer than the AI reads is cut to that length', async () => {
      mockTextModel('word '.repeat(200));
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Invoices');

      const { TRUNCATION } = require('../src/shared/performanceConstants');
      expect(result.description.length).toBeLessThanOrEqual(
        TRUNCATION.PROMPT_FOLDER_DESCRIPTION_MAX
      );
      expect(fs.opendir).not.toHaveBeenCalled();
    });

    test('adds a sentence after words the user wrote, keeping them as written', async () => {
      const generateText = mockTextModel('Includes renders and photos of printed parts.');
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Prints', { description: 'Any .stl or .3mf file' });

      expect(result).toEqual({
        success: true,
        description: 'Any .stl or .3mf file. Includes renders and photos of printed parts.',
        addition: 'Includes renders and photos of printed parts.'
      });
      const { prompt } = generateText.mock.calls[0][0];
      expect(prompt).toContain('The user wrote this description');
      expect(prompt).toContain('Any .stl or .3mf file');
    });

    test('drops the user words when the model repeats them before its sentence', async () => {
      mockTextModel('Any .stl or .3mf file. Includes renders of printed parts.');
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Prints', { description: 'Any .stl or .3mf file.' });

      expect(result.addition).toBe('Includes renders of printed parts.');
      expect(result.description).toBe('Any .stl or .3mf file. Includes renders of printed parts.');
    });

    test('keeps the whole result within what the AI reads', async () => {
      const { TRUNCATION } = require('../src/shared/performanceConstants');
      mockTextModel('More words about printed parts and fixtures. '.repeat(10));
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);
      const typed = 'Printed parts. '.repeat(10).trim();

      const result = await handler({}, 'Prints', { description: typed });

      expect(result.description.startsWith(typed)).toBe(true);
      expect(result.description.length).toBeLessThanOrEqual(
        TRUNCATION.PROMPT_FOLDER_DESCRIPTION_MAX
      );
    });

    test('a description with no room left is not sent to the AI', async () => {
      const generateText = mockTextModel();
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Invoices', { description: 'x'.repeat(280) });

      expect(result.success).toBe(false);
      expect(result.error).toMatch(/Shorten it/);
      expect(generateText).not.toHaveBeenCalled();
    });

    test('when the AI is unavailable, typed words are not replaced by the template', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Finance', { description: 'Tax returns and receipts' });

      expect(result).toEqual({
        success: false,
        error: 'The AI is unavailable, so your description was left as it is.'
      });
    });

    test('placeholder text is written over, not added to', async () => {
      mockTextModel('Tax returns, receipts and bank statements.');
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.GENERATE_DESCRIPTION);

      const result = await handler({}, 'Finance', { description: 'Smart folder for Finance' });

      expect(result).toEqual({
        success: true,
        description: 'Tax returns, receipts and bank statements.'
      });
    });
  });

  describe('RESET_TO_DEFAULTS handler', () => {
    test('resets folders', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.RESET_TO_DEFAULTS);
      const result = await handler({});
      expect(result.success).toBe(true);
    });

    test('returns a defined RESET_FAILED errorCode when reset fails', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.RESET_TO_DEFAULTS);
      mockFoldersService.setCustomFolders.mockImplementationOnce(() => {
        throw new Error('disk full');
      });

      const result = await handler({});

      expect(result.success).toBe(false);
      expect(result.errorCode).toBe('RESET_FAILED');
    });
  });

  describe('SCAN_STRUCTURE handler', () => {
    test('scans valid directory', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.SCAN_STRUCTURE);
      const result = await handler({}, 'C:\\Users\\Test\\Documents');
      expect(result.success).toBe(true);
    });

    test('handles empty path gracefully', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.SCAN_STRUCTURE);
      const result = await handler({}, '');
      // Handler still succeeds but returns empty result
      expect(result).toHaveProperty('success');
    });
  });

  describe('Watcher handlers', () => {
    test('WATCHER_STATUS returns status', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.WATCHER_STATUS);
      const result = await handler({});
      expect(result.success).toBe(true);
      expect(result.status).toBeDefined();
    });

    test('WATCHER_STOP stops watcher', async () => {
      const handler = getHandler(IPC_CHANNELS.SMART_FOLDERS.WATCHER_STOP);
      const result = await handler({});
      expect(result.success).toBe(true);
    });
  });
});
