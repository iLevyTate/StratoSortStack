/**
 * @jest-environment node
 *
 * "Send images to cloud AI": a still image goes to the cloud Analysis
 * provider instead of the local vision model, which took about 16 s an image
 * on a 6 GB GPU. Only when the setting is on and the user accepted the
 * consent text that names images (resolveCloudImageProvider decides both);
 * any failure short of a cancel falls back to the local model.
 *
 * Mock scaffolding shared with imageAnalysis.cancellation.test.js.
 */
const { analyzeImageFile, resetSingletons } = require('../src/main/analysis/imageAnalysis');

const PNG_BYTES = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('png-body')
]);
let mockPreprocessed = PNG_BYTES;

jest.mock('fs', () => ({
  promises: {
    stat: jest.fn(),
    readFile: jest.fn(),
    access: jest.fn()
  }
}));

jest.mock('sharp', () => {
  const mockSharp = jest.fn(() => ({
    metadata: jest.fn().mockResolvedValue({ width: 100, height: 100, format: 'png' }),
    rotate: jest.fn().mockReturnThis(),
    resize: jest.fn().mockReturnThis(),
    png: jest.fn().mockReturnThis(),
    toBuffer: jest.fn(async () => mockPreprocessed)
  }));
  return mockSharp;
});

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

jest.mock('../src/main/services/LlamaService', () => ({
  getInstance: jest.fn()
}));

jest.mock('../src/main/analysis/cloudMedia', () => ({
  resolveCloudImageProvider: jest.fn()
}));

jest.mock('../src/main/analysis/documentLlm', () => ({
  analyzeTextWithLlama: jest.fn()
}));

jest.mock('../src/main/services/FolderMatchingService', () => ({
  matchCategoryToFolder: jest.fn((cat) => cat),
  matchCategoryToFolderWithSuggestion: jest.fn((cat) => ({
    folder: cat,
    suggestedNewFolder: null,
    source: 'matched'
  }))
}));

jest.mock('../src/main/analysis/embeddingQueue/stageQueues', () => ({
  analysisQueue: { enqueue: jest.fn() }
}));

jest.mock('../src/main/analysis/embeddingQueue/queueManager', () => ({
  removeByFilePath: jest.fn()
}));

jest.mock('../src/main/services/AnalysisCacheService', () => {
  const mockCache = { get: jest.fn(), set: jest.fn(), clear: jest.fn() };
  return { getImageAnalysisCache: jest.fn(() => mockCache) };
});

jest.mock('../src/main/services/ServiceContainer', () => ({
  container: { tryResolve: jest.fn(() => null) },
  ServiceIds: { SEARCH_SERVICE: 'searchService' }
}));

jest.mock('../src/main/utils/llmOptimization', () => ({
  globalDeduplicator: {
    generateKey: jest.fn(() => 'test-key'),
    deduplicate: jest.fn((key, fn) => fn())
  }
}));

jest.mock('../src/main/utils/jsonRepair', () => ({
  extractAndParseJSON: jest.fn((text) => {
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  })
}));

jest.mock('../src/main/utils/llmJsonRepair', () => ({
  attemptJsonRepairWithLlama: jest.fn().mockResolvedValue(null),
  attemptProseExtractionWithLlama: jest.fn().mockResolvedValue(null)
}));

jest.mock('../src/main/utils/tesseractUtils', () => ({
  recognizeIfAvailable: jest.fn().mockResolvedValue({ success: false, text: '' })
}));

jest.mock('../src/main/analysis/semanticFolderMatcher', () => {
  const mockMatcher = {
    embeddingCache: { initialized: true },
    initialize: jest.fn(),
    embedText: jest.fn().mockResolvedValue({ vector: [0.1, 0.2] })
  };
  return {
    applySemanticFolderMatching: jest.fn(),
    getServices: jest.fn(() => ({ matcher: mockMatcher })),
    resetSingletons: jest.fn()
  };
});

jest.mock('../src/shared/promiseUtils', () => ({
  withAbortableTimeout: jest.fn((fn) => fn({ signal: {} })),
  createBackgroundWorkTracker: jest.fn(() => ({
    track: jest.fn((p) => p),
    drain: jest.fn(),
    get size() {
      return 0;
    }
  })),
  createInitGuard: jest.fn(() => ({
    isInitialized: () => false,
    initialize: jest.fn(async (fn) => fn()),
    reset: jest.fn(),
    requireInitialized: jest.fn()
  }))
}));

jest.mock('../src/main/services/embedding/embeddingGate', () => ({
  shouldEmbed: jest.fn().mockResolvedValue({ shouldEmbed: true })
}));

jest.mock('../src/shared/folderUtils', () => ({
  findContainingSmartFolder: jest.fn(() => null)
}));

jest.mock('../src/main/analysis/analysisLimits', () => ({
  getAnalysisLimits: jest.fn().mockResolvedValue({ maxImageFileSize: 1024 * 1024 })
}));

const FOLDERS = [
  { name: 'Brand', description: 'Brand marks, logo files and visual design work.' },
  { name: 'Personal', description: 'Family photos and vacation pictures.' }
];

const modelJson = (overrides = {}) =>
  JSON.stringify({
    category: 'Personal',
    keywords: ['dog', 'backyard', 'family'],
    confidence: 88,
    suggestedName: 'dog_in_backyard',
    content_type: 'photograph',
    has_text: false,
    colors: ['green'],
    purpose: 'Family photo of the dog',
    ...overrides
  });

describe('still images sent to the cloud Analysis provider', () => {
  let llama;
  let provider;
  const { resolveCloudImageProvider } = require('../src/main/analysis/cloudMedia');

  beforeEach(() => {
    jest.clearAllMocks();
    resetSingletons();
    mockPreprocessed = PNG_BYTES;

    require('../src/main/services/AnalysisCacheService')
      .getImageAnalysisCache()
      .get.mockReturnValue(null);

    const fs = require('fs').promises;
    fs.stat.mockResolvedValue({ size: 1024, mtimeMs: 1000 });
    // A small image keeps its own bytes; this one is a real PNG.
    fs.readFile.mockResolvedValue(PNG_BYTES);
    fs.access.mockResolvedValue(undefined);

    llama = {
      getConfig: jest.fn().mockResolvedValue({ visionModel: 'test-vision-model' }),
      testConnection: jest.fn().mockResolvedValue({ success: true }),
      listModels: jest.fn().mockResolvedValue([{ name: 'test-vision-model' }]),
      analyzeImage: jest.fn().mockResolvedValue({ response: modelJson({ category: 'Brand' }) }),
      supportsVisionInput: jest.fn().mockResolvedValue(true),
      _shouldUseConservativeVisionProfile: jest.fn(() => false)
    };
    require('../src/main/services/LlamaService').getInstance.mockReturnValue(llama);

    provider = {
      id: 'anthropic',
      _model: 'claude-sonnet-5-5',
      analyze: jest.fn().mockResolvedValue({ text: modelJson() })
    };
    resolveCloudImageProvider.mockResolvedValue(provider);
  });

  test('the image goes to the provider and the local vision model is not called', async () => {
    const result = await analyzeImageFile('/photos/1000007371.jpg', FOLDERS);

    expect(provider.analyze).toHaveBeenCalledTimes(1);
    const [prompt, options] = provider.analyze.mock.calls[0];
    expect(options.images).toEqual([
      { mediaType: 'image/png', data: PNG_BYTES.toString('base64') }
    ]);
    expect(prompt).toMatch(/"Personal" — Family photos/);
    expect(llama.analyzeImage).not.toHaveBeenCalled();
    expect(result.category).toBe('Personal');
    expect(result.provider).toBe('anthropic');
    expect(result.model).toBe('claude-sonnet-5-5');
  });

  test.each(['disabled', 'reconfigured'])(
    'when cloud images are %s during preparation, the image stays local',
    async (change) => {
      const replacement = { ...provider, analyze: jest.fn() };
      resolveCloudImageProvider
        .mockResolvedValueOnce(provider)
        .mockResolvedValue(change === 'disabled' ? null : replacement);

      const result = await analyzeImageFile('/photos/1000007371.jpg', FOLDERS, {
        smartFolderId: 'photos'
      });

      expect(provider.analyze).not.toHaveBeenCalled();
      expect(replacement.analyze).not.toHaveBeenCalled();
      expect(resolveCloudImageProvider).toHaveBeenLastCalledWith('photos');
      expect(llama.analyzeImage).toHaveBeenCalledTimes(1);
      expect(result.category).toBe('Brand');
    }
  );

  test('a reply that is not JSON falls back to the local vision model', async () => {
    provider.analyze.mockResolvedValue({ text: 'A dog in a garden.' });

    const result = await analyzeImageFile('/photos/1000007371.jpg', FOLDERS);

    expect(llama.analyzeImage).toHaveBeenCalledTimes(1);
    expect(result.category).toBe('Brand');
  });

  test('a provider error falls back to the local vision model', async () => {
    provider.analyze.mockRejectedValue(new Error('overloaded'));

    const result = await analyzeImageFile('/photos/1000007371.jpg', FOLDERS);

    expect(llama.analyzeImage).toHaveBeenCalledTimes(1);
    expect(result.category).toBe('Brand');
  });

  test('a local answer is not cached under the cloud model', async () => {
    const cache = require('../src/main/services/AnalysisCacheService').getImageAnalysisCache();
    provider.analyze.mockRejectedValue(new Error('overloaded'));

    await analyzeImageFile('/photos/1000007371.jpg', FOLDERS);
    // The cache key names the cloud model; the next analysis asks it again.
    expect(cache.set).not.toHaveBeenCalled();

    provider.analyze.mockResolvedValue({ text: modelJson() });
    await analyzeImageFile('/photos/1000007371.jpg', FOLDERS);
    expect(cache.set).toHaveBeenCalledTimes(1);
  });

  test('a scan is not read by the local vision model before it goes to the cloud', async () => {
    // "invoice" in the name asks for a text pass first. Tesseract finds
    // nothing here, and the next reader used to be the local vision model.
    await analyzeImageFile('/photos/invoice_scan.png', FOLDERS);

    expect(provider.analyze).toHaveBeenCalledTimes(1);
    expect(llama.analyzeImage).not.toHaveBeenCalled();
  });

  test('a cancel during the upload stops the analysis instead of falling back', async () => {
    const controller = new AbortController();
    provider.analyze.mockImplementation(async () => {
      controller.abort();
      throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    });

    await expect(
      analyzeImageFile('/photos/1000007371.jpg', FOLDERS, { abortSignal: controller.signal })
    ).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
    expect(llama.analyzeImage).not.toHaveBeenCalled();
  });

  test('with no cloud image provider (setting off, no consent, local Analysis) nothing is sent', async () => {
    resolveCloudImageProvider.mockResolvedValue(null);

    const result = await analyzeImageFile('/photos/1000007371.jpg', FOLDERS);

    expect(provider.analyze).not.toHaveBeenCalled();
    expect(llama.analyzeImage).toHaveBeenCalledTimes(1);
    expect(result.category).toBe('Brand');
  });

  test('bytes the provider cannot take (not PNG, JPEG, GIF or WebP) stay local', async () => {
    mockPreprocessed = Buffer.from('BM-bitmap-bytes');
    require('fs').promises.readFile.mockResolvedValue(mockPreprocessed);

    await analyzeImageFile('/photos/scan.bmp', FOLDERS);

    expect(provider.analyze).not.toHaveBeenCalled();
    expect(llama.analyzeImage).toHaveBeenCalledTimes(1);
  });
});
