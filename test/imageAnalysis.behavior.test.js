/**
 * @jest-environment node
 */
const { analyzeImageFile, resetSingletons } = require('../src/main/analysis/imageAnalysis');

// Mock dependencies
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
    toBuffer: jest.fn().mockResolvedValue(Buffer.from('processed-image'))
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
jest.mock(
  '../src/main/analysis/extractors/heicDecode',
  () => ({ decodeHeicToPng: jest.fn().mockResolvedValue(null) }),
  { virtual: true }
);
jest.mock(
  '../src/main/analysis/extractors/svgText',
  () => ({ extractTextFromSvg: jest.fn(() => '') }),
  { virtual: true }
);

jest.mock('../src/main/analysis/documentLlm', () => ({
  analyzeTextWithLlama: jest.fn().mockResolvedValue({
    category: 'General',
    keywords: ['text'],
    confidence: 80,
    suggestedName: 'ocr_analysis'
  })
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

// Mock AnalysisCacheService with a singleton mock
jest.mock('../src/main/services/AnalysisCacheService', () => {
  const mockCache = {
    get: jest.fn(),
    set: jest.fn(),
    clear: jest.fn()
  };
  return {
    getImageAnalysisCache: jest.fn(() => mockCache)
  };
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
  attemptJsonRepairWithLlama: jest.fn(),
  attemptProseExtractionWithLlama: jest.fn()
}));

jest.mock('../src/main/utils/tesseractUtils', () => ({
  recognizeIfAvailable: jest.fn().mockResolvedValue({ success: false, text: '' })
}));

// exif-reader 2.x groups tags by IFD and returns Date objects. Only consulted
// when the sharp metadata mock carries an `exif` buffer.
jest.mock('exif-reader', () =>
  jest.fn(() => ({ Photo: { DateTimeOriginal: new Date(Date.UTC(2023, 4, 9, 10, 0, 0)) } }))
);

// Inline mock definition for semanticFolderMatcher
jest.mock('../src/main/analysis/semanticFolderMatcher', () => {
  const mockMatcher = {
    embeddingCache: { initialized: true },
    initialize: jest.fn(),
    embedText: jest.fn()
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

// Mock fallbackUtils properly as it's used directly
jest.mock('../src/main/analysis/fallbackUtils', () => {
  const actual = jest.requireActual('../src/main/analysis/fallbackUtils');
  return {
    ...actual,
    createFallbackAnalysis: jest.fn((params) => ({
      ...params,
      // The real builder lifts these two out of `options`.
      date: params.options?.date ?? null,
      extractionMethod: params.options?.extractionMethod ?? 'filename_fallback',
      isFallback: true,
      confidence: 60
    })),
    getIntelligentKeywords: jest.fn(() => ['fallback', 'keyword']),
    getIntelligentCategory: jest.fn(() => 'General')
  };
});

// Mock embeddingGate
jest.mock('../src/main/services/embedding/embeddingGate', () => ({
  shouldEmbed: jest.fn().mockResolvedValue({ shouldEmbed: true })
}));

// Mock folderUtils to support destructuring in SUT
jest.mock('../src/shared/folderUtils', () => ({
  findContainingSmartFolder: jest.fn()
}));

const mockGetOrganizationGuidance = jest.fn(async () => '');
jest.mock('../src/main/analysis/organizationGuidance', () => ({
  ...jest.requireActual('../src/main/analysis/organizationGuidance'),
  getOrganizationGuidance: () => mockGetOrganizationGuidance()
}));

describe('Image Analysis Behavior', () => {
  let fs;
  let mockLlamaService;
  let mockCacheInstance;
  let mockMatcherInstance;

  beforeEach(() => {
    jest.clearAllMocks(); // Use clearAllMocks to preserve factory implementations
    resetSingletons();

    // Get fresh mock references
    mockCacheInstance =
      require('../src/main/services/AnalysisCacheService').getImageAnalysisCache();
    mockCacheInstance.get.mockReset().mockReturnValue(null); // Cache miss by default
    mockCacheInstance.set.mockReset();
    mockGetOrganizationGuidance.mockResolvedValue('');

    // Access nested mock: getServices() -> returns object with matcher -> matcher has embedText
    mockMatcherInstance = require('../src/main/analysis/semanticFolderMatcher').getServices()
      .matcher;
    mockMatcherInstance.embedText.mockResolvedValue({ vector: [0.1, 0.2] });

    fs = require('fs').promises;
    // Default fs behavior
    fs.stat.mockResolvedValue({ size: 1024, mtimeMs: 1000 });
    fs.readFile.mockResolvedValue(Buffer.from('image-data'));
    fs.access.mockResolvedValue(undefined);

    mockLlamaService = {
      getConfig: jest.fn().mockResolvedValue({ visionModel: 'test-vision-model' }),
      testConnection: jest.fn().mockResolvedValue({ success: true }),
      listModels: jest.fn().mockResolvedValue([{ name: 'test-vision-model' }]),
      analyzeImage: jest.fn(),
      supportsVisionInput: jest.fn().mockResolvedValue(true),
      _shouldUseConservativeVisionProfile: jest.fn(() => false)
    };
    require('../src/main/services/LlamaService').getInstance.mockReturnValue(mockLlamaService);
    const llmJsonRepair = require('../src/main/utils/llmJsonRepair');
    llmJsonRepair.attemptJsonRepairWithLlama.mockResolvedValue(null);
    llmJsonRepair.attemptProseExtractionWithLlama.mockResolvedValue(null);

    // Setup folderUtils mock default
    require('../src/shared/folderUtils').findContainingSmartFolder.mockReturnValue(null);

    // Setup embeddingGate mock default
    require('../src/main/services/embedding/embeddingGate').shouldEmbed.mockResolvedValue({
      shouldEmbed: true
    });
  });

  test('HEIC is organized by filename with an honest reason and never reaches the vision model (MI-02)', async () => {
    const result = await analyzeImageFile('/photos/IMG_0042.heic', [{ name: 'Photos' }]);

    expect(result.isFallback).toBe(true);
    // A build limitation, not a model gap: the watcher must not spend its
    // provisional retries on a file no vision model install can decode.
    expect(result.extractionMethod).toBe('format_unsupported');
    expect(result.reason).toMatch(/HEIC photos cannot be decoded in this build/);
    expect(mockLlamaService.analyzeImage).not.toHaveBeenCalled();
  });

  test('the HEIC filename fallback carries the file date it says it organizes by', async () => {
    // Noon local time: the fallback names the local day, and noon UTC is
    // already the 5th at UTC+12 and beyond.
    fs.stat.mockResolvedValue({ size: 1024, mtimeMs: new Date(2024, 6, 4, 12).getTime() });

    const result = await analyzeImageFile('/photos/IMG_0042.heic', [{ name: 'Photos' }]);

    expect(result.isFallback).toBe(true);
    expect(result.date).toBe('2024-07-04');
  });

  test('a placeholder EXIF date (unset camera clock) is skipped for the next candidate, or for mtime', async () => {
    const sharp = require('sharp');
    const defaultImpl = sharp.getMockImplementation();
    sharp.mockImplementation(() => ({
      metadata: jest
        .fn()
        .mockResolvedValue({ width: 100, height: 100, format: 'jpeg', exif: Buffer.from('x') }),
      rotate: jest.fn().mockReturnThis(),
      resize: jest.fn().mockReturnThis(),
      png: jest.fn().mockReturnThis(),
      toBuffer: jest.fn().mockResolvedValue(Buffer.from('processed-image'))
    }));
    const exifReader = require('exif-reader');
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({ category: 'Photos', keywords: ['beach'], confidence: 88 })
    });

    try {
      // exif-reader turns "0000:00:00 00:00:00" into 30 November 1899.
      exifReader.mockReturnValueOnce({
        Photo: {
          DateTimeOriginal: new Date(Date.UTC(1899, 10, 30)),
          DateTimeDigitized: new Date(Date.UTC(2021, 0, 15, 9, 0, 0))
        }
      });
      const withFallback = await analyzeImageFile('/path/to/IMG_0001.jpg');
      expect(withFallback.date).toBe('2021-01-15');

      exifReader.mockReturnValueOnce({
        Photo: { DateTimeOriginal: new Date(Date.UTC(1899, 10, 30)) }
      });
      const placeholderOnly = await analyzeImageFile('/path/to/IMG_0002.jpg');
      expect(placeholderOnly.date).not.toBe('1899-11-30');
      expect(placeholderOnly.date).toBeUndefined();
    } finally {
      sharp.mockImplementation(defaultImpl);
    }
  });

  test('HEIC decoded by the bundled FFmpeg goes through the vision model as PNG', async () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), Buffer.from('decoded')]);
    require('../src/main/analysis/extractors/heicDecode').decodeHeicToPng.mockResolvedValueOnce(
      png
    );
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Photos',
        keywords: ['beach'],
        confidence: 85,
        suggestedName: 'beach_day',
        has_text: false
      })
    });

    const result = await analyzeImageFile('/photos/IMG_0043.heic', [{ name: 'Photos' }]);

    expect(
      require('../src/main/analysis/extractors/heicDecode').decodeHeicToPng
    ).toHaveBeenCalledWith('/photos/IMG_0043.heic', expect.any(Object));
    expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(1);
    expect(result.isFallback).toBeFalsy();
    expect(result.category).toBe('Photos');
  });

  test('SVG text is read from the markup and grounds the vision prompt without OCR', async () => {
    const svgText = 'Quarterly revenue by region\nNorth 42%\nSouth 31%\nWest 27%';
    require('../src/main/analysis/extractors/svgText').extractTextFromSvg.mockReturnValueOnce(
      svgText
    );
    fs.readFile.mockResolvedValue(
      Buffer.from('<svg><text>Quarterly revenue by region</text></svg>')
    );
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['revenue'],
        confidence: 90,
        suggestedName: 'revenue_by_region',
        has_text: true
      })
    });

    const result = await analyzeImageFile('/diagrams/revenue.svg');

    expect(mockLlamaService.analyzeImage).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: expect.stringContaining('Quarterly revenue by region') })
    );
    expect(require('../src/main/utils/tesseractUtils').recognizeIfAvailable).not.toHaveBeenCalled();
    expect(result.category).toBe('Finance');
  });

  test('the folder list in the vision prompt is sized to the vision context and keeps the catch-all', async () => {
    const visionContextSize = 4608;
    mockLlamaService.getConfig.mockResolvedValue({
      visionModel: 'test-vision-model',
      visionContextSize
    });
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({ category: 'Uncategorized', keywords: ['x'], confidence: 60 })
    });
    const folders = [
      ...Array.from({ length: 20 }, (_, i) => ({
        name: `Client project ${i + 1}`,
        path: `/out/client-${i + 1}`,
        description: `Photos, scans and receipts for client project ${i + 1}. `.repeat(6),
        isDefault: false
      })),
      {
        name: 'Uncategorized',
        path: '/out/Uncategorized',
        category: 'uncategorized',
        isDefault: true,
        description: "Default folder for files that don't match any smart folder"
      }
    ];

    await analyzeImageFile('/photos/budget-test.jpg', folders);

    const prompt = mockLlamaService.analyzeImage.mock.calls
      .map((call) => String(call[0]?.prompt || ''))
      .find((p) => p.includes('Available smart folders'));
    expect(prompt).toBeDefined();
    const start = prompt.indexOf('Available smart folders');
    const end = prompt.indexOf('Use category EXACTLY');
    expect(start).toBeGreaterThanOrEqual(0);
    const block = prompt.slice(start, end);
    expect(block.length / 3).toBeLessThan(visionContextSize * 0.25);
    expect(block).toContain('"Uncategorized"');
    expect(block).toContain('Photos, scans and receipts');
  });

  describe('an image whose preprocessing fails', () => {
    const sharp = require('sharp');
    let workingSharp;

    beforeEach(() => {
      workingSharp = sharp.getMockImplementation();
      sharp.mockImplementation(() => ({
        metadata: jest.fn().mockRejectedValue(new Error('XML parse error')),
        rotate: jest.fn().mockReturnThis(),
        resize: jest.fn().mockReturnThis(),
        png: jest.fn().mockReturnThis(),
        toBuffer: jest.fn().mockRejectedValue(new Error('XML parse error'))
      }));
    });

    afterEach(() => {
      sharp.mockImplementation(workingSharp);
    });

    // The vision runtime was sent the markup labelled image/png, twice, and
    // each rejection counted against the vision breaker.
    test('is not sent to the vision model when its bytes are not ones the runtime decodes', async () => {
      fs.readFile.mockResolvedValue(Buffer.from('<svg><text>Tom & Jerry</text></svg>'));

      const result = await analyzeImageFile('/diagrams/broken.svg');

      expect(mockLlamaService.analyzeImage).not.toHaveBeenCalled();
      expect(
        require('../src/main/utils/tesseractUtils').recognizeIfAvailable
      ).not.toHaveBeenCalled();
      expect(result.isFallback).toBe(true);
      expect(result.extractionMethod).toBe('filename_fallback');
      // The mocked builder hands its `reason` back as it got it.
      expect(result.reason).toMatch(/could not be decoded/i);
      expect(result.reason).not.toMatch(/vision|unavailable|not loaded/i);
    });

    test('is still analyzed from the text its markup carries', async () => {
      const svgText = 'Quarterly revenue by region\nNorth 42%\nSouth 31%';
      require('../src/main/analysis/extractors/svgText').extractTextFromSvg.mockReturnValueOnce(
        svgText
      );
      fs.readFile.mockResolvedValue(Buffer.from('<svg><text>Revenue & costs</text></svg>'));

      const result = await analyzeImageFile('/diagrams/revenue.svg');

      expect(mockLlamaService.analyzeImage).not.toHaveBeenCalled();
      expect(require('../src/main/analysis/documentLlm').analyzeTextWithLlama).toHaveBeenCalledWith(
        svgText,
        'revenue.svg',
        expect.anything(),
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ forceLocal: true })
      );
      expect(result.isFallback).toBeFalsy();
      expect(result.category).toBe('General');
    });

    test('still goes to the vision model when the bytes are a PNG', async () => {
      fs.readFile.mockResolvedValue(
        Buffer.concat([
          Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
          Buffer.alloc(32)
        ])
      );
      mockLlamaService.analyzeImage.mockResolvedValue({
        response: JSON.stringify({
          category: 'Photos',
          keywords: ['beach'],
          confidence: 85,
          suggestedName: 'beach_day',
          has_text: false
        })
      });

      const result = await analyzeImageFile('/photos/beach.png');

      expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(1);
      expect(result.category).toBe('Photos');
    });
  });

  test('analyzes image successfully with AI', async () => {
    // Mock successful AI response
    const aiResponse = {
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['receipt', 'tax'],
        confidence: 90,
        suggestedName: 'tax_receipt',
        has_text: false
      })
    };
    mockLlamaService.analyzeImage.mockResolvedValue(aiResponse);

    const result = await analyzeImageFile('/path/to/image.png');

    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Finance');
    expect(result.llmSuggestedName).toBe('tax_receipt.png');
    expect(result.suggestedName).toBe('tax_receipt.png'); // Expect extension appended
    expect(mockLlamaService.analyzeImage).toHaveBeenCalledWith(
      expect.objectContaining({
        timeoutMs: 300000
      })
    );
    expect(mockCacheInstance.set).toHaveBeenCalled();
  });

  test('an answer with no category lands in the catch-all folder, never the generic "image"', async () => {
    // The vision model answered without a category and the image
    // was stored with category "image", which is not a Smart Folder.
    const FolderMatchingService = require('../src/main/services/FolderMatchingService');
    FolderMatchingService.matchCategoryToFolderWithSuggestion.mockImplementationOnce((cat) => ({
      folder: cat || 'Uncategorized',
      suggestedNewFolder: null,
      source: 'matched'
    }));
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: null,
        keywords: ['logo', 'sketch'],
        confidence: 70,
        suggestedName: 'icon_sketch',
        has_text: false
      })
    });

    const result = await analyzeImageFile('/path/to/logo.png', [{ name: 'Uncategorized' }]);

    expect(FolderMatchingService.matchCategoryToFolderWithSuggestion).toHaveBeenCalledWith(
      '',
      expect.any(Array)
    );
    expect(result.category).toBe('Uncategorized');
  });

  test('preserves dotted basenames when restoring the source extension', async () => {
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['statement'],
        confidence: 88,
        suggestedName: 'meeting.v2',
        has_text: false
      })
    });

    const result = await analyzeImageFile('/path/to/source-image.png');

    expect(result.suggestedName).toBe('meeting.v2.png');
  });

  test('normalizes fractional model confidence to percentage', async () => {
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['receipt'],
        confidence: 0.85,
        suggestedName: 'receipt_scan',
        has_text: false
      })
    });

    const result = await analyzeImageFile('/path/to/image.png');

    expect(result.confidence).toBe(85);
  });

  test('uses cached result if available', async () => {
    const cachedResult = { category: 'Cached', confidence: 95 };
    mockCacheInstance.get.mockReturnValue(cachedResult);

    const result = await analyzeImageFile('/path/to/image.webp');

    expect(result).toBe(cachedResult);
    expect(mockLlamaService.analyzeImage).not.toHaveBeenCalled();
  });

  test('an unchanged image is analyzed again once the organization instructions change', async () => {
    // A working cache keyed on the signature the code under test builds.
    const store = new Map();
    mockCacheInstance.get.mockImplementation((key) => store.get(key) ?? null);
    mockCacheInstance.set.mockImplementation((key, value) => store.set(key, value));
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['receipt'],
        confidence: 90,
        suggestedName: 'tax_receipt',
        has_text: false
      })
    });

    mockGetOrganizationGuidance.mockResolvedValue('Keep receipts in Finance.');
    await analyzeImageFile('/path/to/guided.png');
    await analyzeImageFile('/path/to/guided.png');
    // Same instructions: the second run is a cache hit.
    expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(1);

    mockGetOrganizationGuidance.mockResolvedValue('Put every receipt in Clients.');
    await analyzeImageFile('/path/to/guided.png');

    expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(2);
    expect(mockLlamaService.analyzeImage.mock.calls[1][0].prompt).toContain(
      'Put every receipt in Clients.'
    );
  });

  test('handles AI engine unavailability gracefully', async () => {
    mockLlamaService.testConnection.mockResolvedValue({ success: false });
    mockLlamaService.supportsVisionInput.mockResolvedValue(false);

    const result = await analyzeImageFile('/path/to/image.png');

    // Check for fallback indicators
    expect(result.confidence).toBe(60);
    expect(result.reason).toMatch(/AI engine unavailable|not loaded/i);
    expect(mockLlamaService.analyzeImage).not.toHaveBeenCalled();
    expect(mockCacheInstance.set).not.toHaveBeenCalled();
  });

  test('continues with vision analysis when preflight is unhealthy but vision is supported', async () => {
    mockLlamaService.testConnection.mockResolvedValue({ success: false, status: 'warming_up' });
    mockLlamaService.supportsVisionInput.mockResolvedValue(true);
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['invoice'],
        confidence: 87,
        suggestedName: 'invoice_scan',
        has_text: false
      })
    });

    const result = await analyzeImageFile('/path/to/image.png');

    expect(mockLlamaService.analyzeImage).toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Finance');
  });

  test('retries image preflight once before fallback', async () => {
    mockLlamaService.testConnection
      .mockResolvedValueOnce({ success: false, status: 'warming_up' })
      .mockResolvedValueOnce({ success: true });
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['invoice'],
        confidence: 85,
        suggestedName: 'invoice_scan'
      })
    });

    const result = await analyzeImageFile('/path/to/image.png');

    expect(mockLlamaService.testConnection).toHaveBeenCalledTimes(2);
    expect(mockLlamaService.analyzeImage).toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Finance');
  });

  test('OCR reads the original image resized for OCR, not the 1024 px vision copy', async () => {
    // Word recall on a 1440p screenshot drops to zero when Tesseract gets the
    // vision model's 1024 px copy. The vision model keeps its copy; OCR gets
    // the original bytes resized to the OCR ceiling.
    const sharp = require('sharp');
    const defaultImpl = sharp.getMockImplementation();
    const resize = jest.fn().mockReturnThis();
    sharp.mockImplementation(() => ({
      metadata: jest.fn().mockResolvedValue({ width: 3000, height: 2000, format: 'png' }),
      rotate: jest.fn().mockReturnThis(),
      resize,
      png: jest.fn().mockReturnThis(),
      toBuffer: jest.fn().mockResolvedValue(Buffer.from('processed-image'))
    }));
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['invoice'],
        confidence: 90,
        has_text: true,
        content_type: 'text_document'
      })
    });
    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({ success: true, text: 'Invoice 123 total due' });

    try {
      await analyzeImageFile('/path/to/invoice_scan.webp');
    } finally {
      sharp.mockImplementation(defaultImpl);
    }

    const widths = resize.mock.calls.map((call) => call[0]?.width);
    expect(widths).toContain(1024); // vision copy
    expect(widths).toContain(2480); // OCR copy, A4 at 150 DPI
    expect(fs.readFile).toHaveBeenCalledTimes(1);
  });

  test('records the EXIF capture date from the exif-reader 2.x shape', async () => {
    const sharp = require('sharp');
    const defaultImpl = sharp.getMockImplementation();
    sharp.mockImplementation(() => ({
      metadata: jest
        .fn()
        .mockResolvedValue({ width: 100, height: 100, format: 'jpeg', exif: Buffer.from('x') }),
      rotate: jest.fn().mockReturnThis(),
      resize: jest.fn().mockReturnThis(),
      png: jest.fn().mockReturnThis(),
      toBuffer: jest.fn().mockResolvedValue(Buffer.from('processed-image'))
    }));
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Photos',
        keywords: ['beach'],
        confidence: 88,
        suggestedName: 'beach_day'
      })
    });

    let result;
    try {
      result = await analyzeImageFile('/path/to/IMG_2041.jpg');
    } finally {
      sharp.mockImplementation(defaultImpl);
    }

    expect(result.date).toBe('2023-05-09');
  });

  test('uses the preprocessed OCR buffer for text-hint pre-extraction', async () => {
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['invoice', 'total'],
        confidence: 90,
        suggestedName: 'invoice_scan',
        has_text: true,
        content_type: 'text_document'
      })
    });

    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'Invoice 123 total amount due and payable'
    });

    await analyzeImageFile('/path/to/invoice_scan.webp');

    expect(recognizeIfAvailable).toHaveBeenCalled();
    expect(recognizeIfAvailable.mock.calls[0][1]).toEqual(Buffer.from('processed-image'));
    expect(fs.readFile).toHaveBeenCalledTimes(1);
  });

  test('continues vision analysis when preprocessing fails', async () => {
    const sharp = require('sharp');
    sharp
      .mockImplementationOnce(() => ({
        metadata: jest.fn().mockResolvedValue({ width: 3000, height: 2000, format: 'png' })
      }))
      .mockImplementationOnce(() => ({
        rotate: jest.fn().mockReturnThis(),
        resize: jest.fn().mockReturnThis(),
        png: jest.fn().mockReturnThis(),
        toBuffer: jest.fn().mockRejectedValue(new Error('sharp conversion failed'))
      }));

    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Finance',
        keywords: ['invoice'],
        confidence: 86,
        suggestedName: 'invoice_scan'
      })
    });

    const result = await analyzeImageFile('/path/to/image.png');

    expect(mockLlamaService.analyzeImage).toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Finance');
  });

  test('routes recoverable vision errors through OCR/text fallback before filename fallback', async () => {
    mockLlamaService.analyzeImage.mockRejectedValue(
      new Error('Failed to parse JSON from vision response (empty response)')
    );
    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'Invoice #123 total amount due'
    });
    const { analyzeTextWithLlama } = require('../src/main/analysis/documentLlm');
    analyzeTextWithLlama.mockResolvedValueOnce({
      category: 'Financial',
      keywords: ['invoice', 'amount'],
      confidence: 84,
      suggestedName: 'invoice_scan'
    });

    const result = await analyzeImageFile('/path/to/invoice_scan.webp');

    expect(analyzeTextWithLlama).toHaveBeenCalled();
    expect(recognizeIfAvailable.mock.calls[0][1]).toEqual(Buffer.from('processed-image'));
    expect(fs.readFile).toHaveBeenCalledTimes(1);
    expect(result.category).toBe('Financial');
    expect(result.analysisWarning).toMatch(/parse json|empty response/i);
    expect(result.reason).not.toBe('AI engine failed');
    // Only what OCR text could tell: a later analysis must try vision again
    // instead of getting this back from the cache.
    expect(mockCacheInstance.set).not.toHaveBeenCalled();
  });

  test('the OCR/text fallback carries the caller abort signal to the text request', async () => {
    // Inside a vision batch, Cancel must also stop the fallback's text
    // request, including any wait for the text model.
    mockLlamaService.analyzeImage.mockRejectedValue(
      new Error('Failed to parse JSON from vision response (empty response)')
    );
    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'Invoice #123 total amount due'
    });
    const { analyzeTextWithLlama } = require('../src/main/analysis/documentLlm');
    analyzeTextWithLlama.mockResolvedValueOnce({
      category: 'Financial',
      keywords: ['invoice'],
      confidence: 84,
      suggestedName: 'invoice_scan'
    });
    const controller = new AbortController();

    await analyzeImageFile('/path/to/invoice_scan.webp', [], { abortSignal: controller.signal });

    const textOptions = analyzeTextWithLlama.mock.calls[0][5];
    expect(textOptions).toEqual(
      expect.objectContaining({ forceLocal: true, signal: controller.signal })
    );
  });

  test('treats vision timeouts as recoverable fallback errors without claiming CPU mode', async () => {
    mockLlamaService.analyzeImage.mockRejectedValue(
      new Error('Image analysis timed out before the vision runtime responded.')
    );
    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'OCR extracted text from a slow vision request'
    });
    const { analyzeTextWithLlama } = require('../src/main/analysis/documentLlm');
    analyzeTextWithLlama.mockResolvedValueOnce({
      category: 'Work',
      keywords: ['ocr', 'slow'],
      confidence: 81,
      suggestedName: 'slow_vision_fallback'
    });

    const result = await analyzeImageFile('/path/to/slow-image.webp');

    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Work');
    expect(result.analysisWarning).toMatch(/timed out/i);
    expect(result.analysisWarning).not.toMatch(/cpu mode/i);
  });

  test('OCR/text fallback after a vision failure re-reads the file instead of holding the original', async () => {
    // A photo with no text hint keeps nothing but the vision copy through
    // the vision call; the rare OCR pass pays one extra disk read.
    mockLlamaService.analyzeImage.mockRejectedValue(new Error('model returned malformed JSON'));

    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'Screenshot text extracted from processed image buffer'
    });

    const { analyzeTextWithLlama } = require('../src/main/analysis/documentLlm');
    analyzeTextWithLlama.mockResolvedValueOnce({
      category: 'Work',
      keywords: ['screenshot', 'notes'],
      confidence: 83,
      suggestedName: 'meeting_notes'
    });

    const result = await analyzeImageFile('/path/to/image.webp');

    expect(recognizeIfAvailable).toHaveBeenCalled();
    expect(recognizeIfAvailable.mock.calls[0][1]).toEqual(Buffer.from('processed-image'));
    expect(fs.readFile).toHaveBeenCalledTimes(2);
    expect(fs.readFile).toHaveBeenLastCalledWith('/path/to/image.webp');
    expect(analyzeTextWithLlama).toHaveBeenCalled();
    expect(result.category).toBe('Work');
  });

  test('continues OCR/text fallback when OCR preprocessing fails', async () => {
    // Bytes Tesseract reads as they are: a PNG by its signature.
    const pngBytes = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from('image-data')
    ]);
    fs.readFile.mockResolvedValue(pngBytes);
    const sharp = require('sharp');
    sharp
      .mockImplementationOnce(() => ({
        metadata: jest.fn().mockResolvedValue({ width: 3000, height: 2000, format: 'png' })
      }))
      .mockImplementationOnce(() => ({
        rotate: jest.fn().mockReturnThis(),
        resize: jest.fn().mockReturnThis(),
        png: jest.fn().mockReturnThis(),
        toBuffer: jest.fn().mockRejectedValue(new Error('sharp conversion failed'))
      }))
      .mockImplementationOnce(() => ({
        metadata: jest.fn().mockResolvedValue({ width: 3000, height: 2000, format: 'png' })
      }))
      .mockImplementationOnce(() => ({
        rotate: jest.fn().mockReturnThis(),
        resize: jest.fn().mockReturnThis(),
        png: jest.fn().mockReturnThis(),
        toBuffer: jest.fn().mockRejectedValue(new Error('sharp conversion failed'))
      }));

    mockLlamaService.analyzeImage.mockRejectedValue(new Error('model returned malformed JSON'));

    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'Screenshot text extracted from original image buffer'
    });

    const { analyzeTextWithLlama } = require('../src/main/analysis/documentLlm');
    analyzeTextWithLlama.mockResolvedValueOnce({
      category: 'Work',
      keywords: ['screenshot', 'notes'],
      confidence: 83,
      suggestedName: 'meeting_notes'
    });

    const result = await analyzeImageFile('/path/to/image.png');

    expect(recognizeIfAvailable).toHaveBeenCalled();
    expect(recognizeIfAvailable.mock.calls[0][1]).toEqual(pngBytes);
    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Work');
  });

  test('skips JSON repair for prose-like vision responses and uses prose extraction directly', async () => {
    mockLlamaService.analyzeImage
      .mockResolvedValueOnce({
        response: 'The image appears to be a team structure chart for a project meeting.'
      })
      .mockResolvedValueOnce({
        response: 'This is a prose-only retry response that still does not follow JSON.'
      });

    const { extractAndParseJSON } = require('../src/main/utils/jsonRepair');
    extractAndParseJSON
      .mockReturnValueOnce(null)
      .mockReturnValueOnce(null)
      .mockReturnValueOnce({
        category: 'Work',
        keywords: ['team', 'project'],
        confidence: 88,
        suggestedName: 'team_structure',
        has_text: true
      });

    const {
      attemptJsonRepairWithLlama,
      attemptProseExtractionWithLlama
    } = require('../src/main/utils/llmJsonRepair');
    attemptProseExtractionWithLlama.mockResolvedValueOnce(
      JSON.stringify({
        category: 'Work',
        keywords: ['team', 'project'],
        confidence: 88,
        suggestedName: 'team_structure',
        has_text: true
      })
    );

    const result = await analyzeImageFile('/path/to/image.webp');

    expect(attemptJsonRepairWithLlama).not.toHaveBeenCalled();
    expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(2);
    expect(attemptProseExtractionWithLlama).toHaveBeenCalledTimes(1);
    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Work');
  });

  test('recovers prose-like vision output with a strict vision retry before prose extraction', async () => {
    mockLlamaService.analyzeImage
      .mockResolvedValueOnce({
        response: 'The image appears to be an invoice with line items and totals.'
      })
      .mockResolvedValueOnce({
        response: JSON.stringify({
          category: 'Financial',
          keywords: ['invoice', 'totals', 'line_items'],
          confidence: 91,
          suggestedName: 'invoice_totals',
          has_text: true,
          content_type: 'text_document'
        })
      });

    const {
      attemptJsonRepairWithLlama,
      attemptProseExtractionWithLlama
    } = require('../src/main/utils/llmJsonRepair');

    const result = await analyzeImageFile('/path/to/invoice_photo.png');

    expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(2);
    expect(attemptJsonRepairWithLlama).not.toHaveBeenCalled();
    expect(attemptProseExtractionWithLlama).not.toHaveBeenCalled();
    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Financial');
    expect(result.suggestedName).toBe('invoice_totals.png');
  });

  describe('malformed vision JSON', () => {
    // Truncated JSON: not prose-like, unparseable, and long enough (>= 50
    // chars) for the strict vision retry.
    const MALFORMED = '{"category": "Projects", "keywords": ["bracket", "mount"], "confidence": 8';
    const VALID = {
      category: 'Engineering',
      keywords: ['bracket', 'mount', 'render'],
      confidence: 87,
      suggestedName: 'bracket_render',
      has_text: false
    };

    test('retries with the strict vision prompt before the text-model repair', async () => {
      const strictMalformed = '{"category": "Engineering", "keywords": ["bracket"], "confi';
      mockLlamaService.analyzeImage
        .mockResolvedValueOnce({ response: MALFORMED })
        .mockResolvedValueOnce({ response: strictMalformed });
      const { attemptJsonRepairWithLlama } = require('../src/main/utils/llmJsonRepair');
      attemptJsonRepairWithLlama.mockResolvedValueOnce(JSON.stringify(VALID));

      const result = await analyzeImageFile('/path/to/render.png');

      expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(2);
      expect(mockLlamaService.analyzeImage.mock.calls[1][0].prompt).toContain(
        'STRICT OUTPUT REQUIREMENT'
      );
      expect(attemptJsonRepairWithLlama).toHaveBeenCalledTimes(1);
      expect(mockLlamaService.analyzeImage.mock.invocationCallOrder[1]).toBeLessThan(
        attemptJsonRepairWithLlama.mock.invocationCallOrder[0]
      );
      // The strict answer was written under the stricter JSON instruction, so
      // it is the one handed to the repair.
      expect(attemptJsonRepairWithLlama.mock.calls[0][1]).toBe(strictMalformed);
      expect(attemptJsonRepairWithLlama.mock.calls[0][2].schema).toBeDefined();
      expect(result.error).toBeUndefined();
      expect(result.category).toBe('Engineering');
    });

    test('never loads the text model for repair when the strict vision retry parses', async () => {
      mockLlamaService.analyzeImage
        .mockResolvedValueOnce({ response: MALFORMED })
        .mockResolvedValueOnce({ response: JSON.stringify(VALID) });
      const {
        attemptJsonRepairWithLlama,
        attemptProseExtractionWithLlama
      } = require('../src/main/utils/llmJsonRepair');

      const result = await analyzeImageFile('/path/to/render.png');

      expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(2);
      expect(attemptJsonRepairWithLlama).not.toHaveBeenCalled();
      expect(attemptProseExtractionWithLlama).not.toHaveBeenCalled();
      expect(result.error).toBeUndefined();
      expect(result.category).toBe('Engineering');
    });

    test('repairs the original answer and then tries prose extraction when the strict retry fails', async () => {
      mockLlamaService.analyzeImage
        .mockResolvedValueOnce({ response: MALFORMED })
        .mockRejectedValueOnce(new Error('vision runtime crashed'));
      const {
        attemptJsonRepairWithLlama,
        attemptProseExtractionWithLlama
      } = require('../src/main/utils/llmJsonRepair');
      attemptProseExtractionWithLlama.mockResolvedValueOnce(JSON.stringify(VALID));

      const result = await analyzeImageFile('/path/to/render.png');

      expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(2);
      expect(attemptJsonRepairWithLlama).toHaveBeenCalledTimes(1);
      expect(attemptJsonRepairWithLlama.mock.calls[0][1]).toBe(MALFORMED);
      expect(attemptProseExtractionWithLlama).toHaveBeenCalledTimes(1);
      expect(attemptJsonRepairWithLlama.mock.invocationCallOrder[0]).toBeLessThan(
        attemptProseExtractionWithLlama.mock.invocationCallOrder[0]
      );
      expect(result.error).toBeUndefined();
      expect(result.category).toBe('Engineering');
    });

    test('a cancel during the strict retry does not go on to load the text model', async () => {
      const controller = new AbortController();
      mockLlamaService.analyzeImage
        .mockResolvedValueOnce({ response: MALFORMED })
        .mockImplementationOnce(async () => {
          controller.abort();
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        });
      const {
        attemptJsonRepairWithLlama,
        attemptProseExtractionWithLlama
      } = require('../src/main/utils/llmJsonRepair');

      await expect(
        analyzeImageFile('/path/to/render.png', [], { abortSignal: controller.signal })
      ).rejects.toMatchObject({ code: 'OPERATION_CANCELLED' });
      expect(mockLlamaService.analyzeImage.mock.calls[1][0].signal).toBe(controller.signal);
      expect(attemptJsonRepairWithLlama).not.toHaveBeenCalled();
      expect(attemptProseExtractionWithLlama).not.toHaveBeenCalled();
    });

    test('a short malformed answer skips the strict retry and goes straight to repair', async () => {
      mockLlamaService.analyzeImage.mockResolvedValueOnce({ response: '{"category": "Wo' });
      const {
        attemptJsonRepairWithLlama,
        attemptProseExtractionWithLlama
      } = require('../src/main/utils/llmJsonRepair');
      attemptJsonRepairWithLlama.mockResolvedValueOnce(JSON.stringify(VALID));

      const result = await analyzeImageFile('/path/to/render.png');

      expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(1);
      expect(attemptJsonRepairWithLlama).toHaveBeenCalledTimes(1);
      expect(attemptJsonRepairWithLlama.mock.calls[0][1]).toBe('{"category": "Wo');
      expect(attemptProseExtractionWithLlama).not.toHaveBeenCalled();
      expect(result.category).toBe('Engineering');
    });
  });

  test('routes non-recoverable vision error payloads through final OCR/text fallback', async () => {
    mockLlamaService.analyzeImage
      .mockResolvedValueOnce({
        response: JSON.stringify({
          error: 'gpu overload',
          confidence: 60
        })
      })
      .mockResolvedValueOnce({
        response: JSON.stringify({
          error: 'gpu overload',
          confidence: 60
        })
      });

    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'Invoice #987 subtotal tax total due'
    });

    const { analyzeTextWithLlama } = require('../src/main/analysis/documentLlm');
    analyzeTextWithLlama.mockResolvedValueOnce({
      category: 'Financial',
      keywords: ['invoice', 'total'],
      confidence: 82,
      suggestedName: 'invoice_987'
    });

    const result = await analyzeImageFile('/path/to/invoice_photo.png');

    expect(result.error).toBeUndefined();
    expect(result.category).toBe('Financial');
    expect(result.analysisWarning).toMatch(/gpu overload/i);
  });

  test('post-vision OCR re-reads the file for an image with no text hint', async () => {
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Work',
        keywords: ['memo'],
        confidence: 45,
        has_text: true,
        content_type: 'text_document'
      })
    });

    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: true,
      text: 'Post vision OCR text from the processed image buffer'
    });

    const result = await analyzeImageFile('/path/to/image.webp');

    expect(recognizeIfAvailable).toHaveBeenCalled();
    expect(recognizeIfAvailable.mock.calls[0][1]).toEqual(Buffer.from('processed-image'));
    expect(fs.readFile).toHaveBeenCalledTimes(2);
    expect(fs.readFile).toHaveBeenLastCalledWith('/path/to/image.webp');
    expect(result.error).toBeUndefined();
  });

  test('skips vision-based OCR passes when conservative vision mode is active', async () => {
    mockLlamaService._shouldUseConservativeVisionProfile.mockReturnValue(true);
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Work',
        keywords: ['memo'],
        confidence: 45,
        has_text: true,
        content_type: 'text_document'
      })
    });

    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValueOnce({
      success: false,
      text: ''
    });

    const result = await analyzeImageFile('/path/to/image.webp');

    expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(1);
    expect(result.error).toBeUndefined();
  });

  test('detects hallucination (financial doc -> landscape)', async () => {
    // Filename suggests financial, AI suggests landscape
    const aiResponse = {
      response: JSON.stringify({
        category: 'Nature',
        keywords: ['sunset', 'beach'],
        confidence: 90,
        suggestedName: 'sunset_beach',
        has_text: false,
        content_type: 'photograph'
      })
    };
    mockLlamaService.analyzeImage.mockResolvedValue(aiResponse);

    const result = await analyzeImageFile('/path/to/invoice_2024.png');

    // Should detect hallucination and penalize confidence
    expect(result.validation_warnings).toBeDefined();
    expect(result.validation_warnings.some((w) => w.includes('HALLUCINATION'))).toBe(true);
    expect(result.confidence).toBeLessThan(50);
  });

  test('queues embedding if in smart folder', async () => {
    // Mock smart folder match using the proper mock
    const smartFolders = [{ name: 'Docs', path: '/path/to' }];
    require('../src/shared/folderUtils').findContainingSmartFolder.mockReturnValue(smartFolders[0]);

    // Mock successful AI response
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({ category: 'Docs', keywords: [], confidence: 80 })
    });

    await analyzeImageFile('/path/to/image.png', smartFolders);

    // Verify embedding was queued
    const { analysisQueue } = require('../src/main/analysis/embeddingQueue/stageQueues');
    expect(analysisQueue.enqueue).toHaveBeenCalled();
  });

  test('skips image embedding enqueue when file moves before persistence', async () => {
    const smartFolders = [{ name: 'Docs', path: '/path/to' }];
    require('../src/shared/folderUtils').findContainingSmartFolder.mockReturnValue(smartFolders[0]);
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({ category: 'Docs', keywords: [], confidence: 80 })
    });
    fs.access.mockRejectedValueOnce(new Error('missing'));

    const result = await analyzeImageFile('/path/to/image.png', smartFolders);

    const { analysisQueue } = require('../src/main/analysis/embeddingQueue/stageQueues');
    expect(result._fileMovedDuringAnalysis).toBe(true);
    expect(result.embeddingStatus).toBe('skipped');
    expect(analysisQueue.enqueue).not.toHaveBeenCalled();
  });

  test('post-vision OCR never asks the vision model to read the image a second time', async () => {
    // Vision has just described this image. When Tesseract finds no text,
    // the old post-vision pass fell back to a second full vision inference
    // (tens of seconds) on the same picture.
    mockLlamaService.analyzeImage.mockResolvedValue({
      response: JSON.stringify({
        category: 'Work',
        keywords: ['memo'],
        confidence: 45,
        has_text: true,
        content_type: 'text_document'
      })
    });
    const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
    recognizeIfAvailable.mockResolvedValue({ success: false, text: '' });

    const result = await analyzeImageFile('/path/to/image.webp');

    expect(recognizeIfAvailable).toHaveBeenCalled();
    expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(1);
    expect(result.error).toBeUndefined();
  });

  describe('an OCR result that stands in for the vision model is not cached', () => {
    const visionAnswer = {
      response: JSON.stringify({
        category: 'Photos',
        keywords: ['desk', 'paper'],
        confidence: 88,
        suggestedName: 'desk_photo'
      })
    };

    const ocrReadsAnInvoice = () => {
      const { recognizeIfAvailable } = require('../src/main/utils/tesseractUtils');
      recognizeIfAvailable.mockResolvedValueOnce({
        success: true,
        text: 'Invoice #555 subtotal tax total due'
      });
      const { analyzeTextWithLlama } = require('../src/main/analysis/documentLlm');
      analyzeTextWithLlama.mockResolvedValueOnce({
        category: 'Financial',
        keywords: ['invoice', 'total'],
        confidence: 82,
        suggestedName: 'invoice_555'
      });
    };

    afterEach(() => {
      mockCacheInstance.set.mockReset();
    });

    test('after an error OCR is the last resort for (the breaker of the vision runtime is open)', async () => {
      mockLlamaService.analyzeImage.mockRejectedValue(
        new Error('Circuit breaker is OPEN for llama-vision')
      );
      ocrReadsAnInvoice();

      const result = await analyzeImageFile('/path/to/IMG_0412.png');

      // The fresh request was made before OCR stood in.
      expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(2);
      expect(result.category).toBe('Financial');
      expect(result.analysisWarning).toMatch(/circuit breaker is open/i);
      expect(mockCacheInstance.set).not.toHaveBeenCalled();
    });

    test('when the vision model cannot take images right now', async () => {
      mockLlamaService.supportsVisionInput.mockResolvedValue(false);
      ocrReadsAnInvoice();

      const result = await analyzeImageFile('/path/to/IMG_0412.png');

      expect(mockLlamaService.analyzeImage).not.toHaveBeenCalled();
      expect(result.category).toBe('Financial');
      expect(mockCacheInstance.set).not.toHaveBeenCalled();
    });

    test('so the next analysis of the image asks the vision model again', async () => {
      const remembered = new Map();
      mockCacheInstance.set.mockImplementation((key, value) => remembered.set(key, value));
      mockCacheInstance.get.mockImplementation((key) => remembered.get(key) ?? null);
      mockLlamaService.analyzeImage
        .mockRejectedValueOnce(new Error('Circuit breaker is OPEN for llama-vision'))
        .mockRejectedValueOnce(new Error('Circuit breaker is OPEN for llama-vision'))
        .mockResolvedValue(visionAnswer);
      ocrReadsAnInvoice();

      const first = await analyzeImageFile('/path/to/IMG_0412.png');
      const second = await analyzeImageFile('/path/to/IMG_0412.png');

      expect(first.category).toBe('Financial');
      expect(mockLlamaService.analyzeImage).toHaveBeenCalledTimes(3);
      expect(second.category).toBe('Photos');
      expect(second.analysisWarning).toBeUndefined();
      // What the vision model said is what later analyses get back.
      expect([...remembered.values()].map((entry) => entry.category)).toEqual(['Photos']);
    });
  });

  describe('hand-off to the watchers once the queue accepts the image vector', () => {
    const visionResponse = {
      response: JSON.stringify({ category: 'Docs', keywords: ['a', 'b'], confidence: 80 })
    };

    test('says the file vector is queued, and only for this run (not in the cache)', async () => {
      mockLlamaService.analyzeImage.mockResolvedValue(visionResponse);
      const { analysisQueue } = require('../src/main/analysis/embeddingQueue/stageQueues');
      analysisQueue.enqueue.mockResolvedValueOnce({ success: true, warnings: [] });

      const result = await analyzeImageFile('/path/to/image.png', []);

      expect(analysisQueue.enqueue).toHaveBeenCalledTimes(1);
      expect(result._embeddingForPersistence).toMatchObject({
        wasEnqueued: true,
        meta: { path: '/path/to/image.png' }
      });
      // A later cache hit queues nothing, so the stored copy must not say it did.
      expect(mockCacheInstance.set).toHaveBeenCalledTimes(1);
      const cached = mockCacheInstance.set.mock.calls[0][1];
      expect(cached._embeddingForPersistence.wasEnqueued).toBe(false);
    });

    test('corrects the folder matcher hand-off, which leaves images "not queued"', async () => {
      mockLlamaService.analyzeImage.mockResolvedValue(visionResponse);
      const { applySemanticFolderMatching } = require('../src/main/analysis/semanticFolderMatcher');
      applySemanticFolderMatching.mockImplementationOnce(async ({ analysis, filePath }) => {
        analysis._embeddingForPersistence = {
          vector: [0.3, 0.4],
          model: 'embed-model',
          meta: { path: filePath, summary: 'An image' },
          wasEnqueued: false
        };
        return analysis;
      });
      const { analysisQueue } = require('../src/main/analysis/embeddingQueue/stageQueues');
      analysisQueue.enqueue.mockResolvedValueOnce({ success: true, warnings: [] });

      const result = await analyzeImageFile('/path/to/image.png', []);

      expect(analysisQueue.enqueue.mock.calls[0][0].vector).toEqual([0.3, 0.4]);
      expect(result._embeddingForPersistence).toMatchObject({
        vector: [0.3, 0.4],
        wasEnqueued: true
      });
    });

    test('claims nothing when the queue refused the vector', async () => {
      mockLlamaService.analyzeImage.mockResolvedValue(visionResponse);
      const { analysisQueue } = require('../src/main/analysis/embeddingQueue/stageQueues');
      analysisQueue.enqueue.mockResolvedValueOnce({ success: false, reason: 'shutting_down' });

      const result = await analyzeImageFile('/path/to/image.png', []);

      expect(analysisQueue.enqueue).toHaveBeenCalledTimes(1);
      expect(result._embeddingForPersistence?.wasEnqueued).toBeFalsy();
    });
  });
});
