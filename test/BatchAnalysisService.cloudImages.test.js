/**
 * With "Send images to cloud AI" on, the image section is cloud work: the
 * local 6 GB GPU recommended one file at a time and the batch loaded the local
 * vision model for the section, though no image went near it.
 */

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

jest.mock('../src/shared/config/index', () => ({
  get: jest.fn((key, defaultValue) => defaultValue)
}));

jest.mock('../src/main/utils/systemMemory', () => ({
  getAvailableMemoryBytes: jest.fn(async () => 4 * 1024 * 1024 * 1024),
  peekAvailableMemoryBytes: jest.fn(() => 8 * 1024 * 1024 * 1024)
}));

const mockBatchProcessor = {
  concurrencyLimit: 3,
  processBatch: jest.fn(),
  getStats: jest.fn().mockReturnValue({ totalProcessed: 0, totalErrors: 0 })
};
jest.mock('../src/main/utils/llmOptimization', () => ({
  globalBatchProcessor: mockBatchProcessor,
  BatchProcessor: jest.fn().mockImplementation(() => mockBatchProcessor)
}));

// The local hardware can take one model call at a time.
jest.mock('../src/main/services/PerformanceService', () => ({
  getRecommendedConcurrency: jest.fn().mockResolvedValue({
    maxConcurrent: 1,
    reason: 'low VRAM',
    vramMB: 6000
  })
}));

jest.mock('../src/main/services/ModelAccessCoordinator', () => ({
  getInstance: jest.fn(() => ({
    getQueueStats: jest.fn().mockReturnValue({
      text: { queued: 0, pending: 0 },
      vision: { queued: 0, pending: 0 },
      embedding: { queued: 0, pending: 0 }
    })
  }))
}));

const mockLlama = {
  enterVisionBatchMode: jest.fn().mockResolvedValue(undefined),
  exitVisionBatchMode: jest.fn().mockResolvedValue(undefined)
};
jest.mock('../src/main/services/LlamaService', () => ({
  getInstance: jest.fn(() => mockLlama)
}));

jest.mock('../src/main/analysis/documentAnalysis', () => ({
  analyzeDocumentFile: jest.fn(),
  flushAllEmbeddings: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../src/main/analysis/imageAnalysis', () => ({
  analyzeImageFile: jest.fn(async () => ({ category: 'Personal', confidence: 80 })),
  flushAllEmbeddings: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../src/main/services/ParallelEmbeddingService', () => ({
  getInstance: jest.fn(() => ({
    concurrencyLimit: 5,
    getStats: jest.fn().mockReturnValue({}),
    setConcurrencyLimit: jest.fn()
  }))
}));
jest.mock('../src/main/analysis/embeddingQueue/stageQueues', () => ({
  analysisQueue: {
    getStats: jest.fn().mockReturnValue({ queueLength: 0 }),
    onProgress: jest.fn().mockReturnValue(() => {}),
    forceFlush: jest.fn().mockResolvedValue(undefined),
    shutdown: jest.fn().mockResolvedValue(undefined)
  }
}));
jest.mock('../src/main/analysis/embeddingQueue/queueManager', () => ({
  forceFlush: jest.fn().mockResolvedValue(undefined),
  shutdown: jest.fn().mockResolvedValue(undefined)
}));

const mockRouter = {
  imageConsent: true,
  previewChoiceId: jest.fn(() => 'anthropic'),
  hasImageConsent: jest.fn(() => mockRouter.imageConsent)
};
jest.mock('../src/main/ipc/aiProvider', () => ({
  getActiveAiRouter: jest.fn(() => mockRouter)
}));
const mockSettings = { sendImagesToCloud: true };
jest.mock('../src/main/services/SettingsService', () => ({
  getInstance: () => ({ getAll: () => mockSettings })
}));

const BatchAnalysisService = require('../src/main/services/BatchAnalysisService');
const IMAGES = ['/in/a.png', '/in/b.png', '/in/c.png', '/in/d.png'];

describe('the image section when images go to the cloud', () => {
  let service;
  const imageSectionConcurrency = () =>
    mockBatchProcessor.processBatch.mock.calls[0][2].concurrency;

  beforeEach(() => {
    jest.clearAllMocks();
    mockSettings.sendImagesToCloud = true;
    mockRouter.imageConsent = true;
    mockRouter.previewChoiceId.mockReturnValue('anthropic');
    mockBatchProcessor.processBatch.mockImplementation(async (items, processor) => {
      const results = [];
      for (let i = 0; i < items.length; i++) results.push(await processor(items[i], i));
      return { results, errors: [], successful: results.length };
    });
    service = new BatchAnalysisService({ concurrency: 1 });
  });

  test('runs images in parallel and does not load the local vision model', async () => {
    await service.analyzeFiles(IMAGES, [], { concurrency: 4, autoConcurrency: true });

    expect(imageSectionConcurrency()).toBe(4);
    expect(mockLlama.enterVisionBatchMode).not.toHaveBeenCalled();
  });

  test('with the setting off, images stay on the local model one at a time', async () => {
    mockSettings.sendImagesToCloud = false;

    await service.analyzeFiles(IMAGES, [], { concurrency: 4, autoConcurrency: true });

    expect(imageSectionConcurrency()).toBe(1);
    expect(mockLlama.enterVisionBatchMode).toHaveBeenCalled();
  });

  test('without consent to the image text, images stay local', async () => {
    mockRouter.imageConsent = false;

    await service.analyzeFiles(IMAGES, [], { concurrency: 4, autoConcurrency: true });

    expect(imageSectionConcurrency()).toBe(1);
  });
});
