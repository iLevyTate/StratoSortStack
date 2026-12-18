/**
 * @jest-environment node
 *
 * Dispatch for the file types the README promised but nothing read: 3D and
 * design files, notebooks, tar/gz archives, and the head read for oversize
 * text files. The readers themselves are unit-tested in test/extractors.*.
 */
const fs = require('fs');

jest.mock('../src/shared/logger', () => {
  const logger = {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
    setContext: jest.fn()
  };
  return { createLogger: jest.fn(() => logger), logger };
});

jest.mock('../src/main/analysis/documentExtractors', () => ({
  extractTextFromPdf: jest.fn(),
  extractTextFromPdfRaw: jest.fn(),
  ocrPdfIfNeeded: jest.fn(),
  ocrPdfIfNeededRaw: jest.fn(),
  isEncryptedPdfError: jest.fn(() => false),
  extractTextFromDoc: jest.fn(),
  extractTextFromDocx: jest.fn(),
  extractTextFromCsv: jest.fn(),
  extractTextFromXlsx: jest.fn(),
  extractTextFromPptx: jest.fn(),
  extractTextFromXls: jest.fn(),
  extractTextFromPpt: jest.fn(),
  extractTextFromOdfZip: jest.fn(),
  extractTextFromEpub: jest.fn(),
  extractTextFromEml: jest.fn(),
  extractTextFromMsg: jest.fn(),
  extractTextFromKml: jest.fn(),
  extractTextFromKmz: jest.fn(),
  extractPlainTextFromRtf: jest.fn(),
  extractPlainTextFromXml: jest.fn(),
  extractPlainTextFromHtml: jest.fn(),
  readTextFileWithEncoding: jest.fn(),
  listZipEntryNames: jest.fn()
}));

jest.mock(
  '../src/main/analysis/extractors/cadDesignExtractors',
  () => ({
    extractTextFromStl: jest.fn(),
    extractTextFromObj: jest.fn(),
    extractTextFrom3mf: jest.fn(),
    extractTextFromGcode: jest.fn(),
    extractTextFromEps: jest.fn(),
    extractTextFromAi: jest.fn()
  }),
  { virtual: true }
);
jest.mock(
  '../src/main/analysis/extractors/notebookExtractor',
  () => ({ extractTextFromIpynb: jest.fn() }),
  { virtual: true }
);
jest.mock(
  '../src/main/analysis/extractors/archiveListing',
  () => ({
    describeArchive: jest.fn(),
    classifyArchiveExtension: jest.fn((name) =>
      /\.tar$/i.test(name)
        ? 'tar'
        : /\.tgz$/i.test(name)
          ? 'tgz'
          : /\.gz$/i.test(name)
            ? 'gzip'
            : null
    )
  }),
  { virtual: true }
);

jest.mock('../src/main/analysis/documentLlm', () => ({
  analyzeTextWithLlama: jest.fn(),
  normalizeCategoryToSmartFolders: jest.fn((category) => category),
  AppConfig: { ai: { textAnalysis: { defaultModel: 'test-model' } } }
}));
jest.mock('../src/main/llamaUtils', () => ({
  getLlamaService: jest.fn(() => null),
  loadLlamaConfig: jest.fn(async () => ({ textModel: 'test-model' }))
}));
jest.mock('../src/main/services/ServiceContainer', () => ({
  container: { tryResolve: jest.fn(() => null), has: jest.fn(() => false) },
  ServiceIds: { SEARCH_SERVICE: 'SEARCH_SERVICE' }
}));
jest.mock('../src/main/analysis/semanticFolderMatcher', () => ({
  applySemanticFolderMatching: jest.fn(async (result) => result)
}));
jest.mock('../src/main/analysis/embeddingQueue/stageQueues', () => ({
  analysisQueue: { add: jest.fn((fn) => fn()) }
}));
jest.mock('../src/main/utils/llmOptimization', () => ({
  globalDeduplicator: {
    dedupe: jest.fn((key, fn) => fn()),
    deduplicate: jest.fn((key, fn) => fn()),
    generateKey: jest.fn(() => 'dedup-key')
  }
}));
jest.mock('../src/main/analysis/namingContextBm25', () => ({
  fetchNamingContextFromBm25: jest.fn(async () => [])
}));
jest.mock('../src/main/analysis/analysisLimits', () => ({
  getAnalysisLimits: jest.fn(async () => ({ maxTextFileSize: 16 }))
}));

const mockGetOrganizationGuidance = jest.fn(async () => '');
jest.mock('../src/main/analysis/organizationGuidance', () => ({
  ...jest.requireActual('../src/main/analysis/organizationGuidance'),
  getOrganizationGuidance: () => mockGetOrganizationGuidance()
}));

const extractors = require('../src/main/analysis/documentExtractors');
const cad = require('../src/main/analysis/extractors/cadDesignExtractors');
const notebook = require('../src/main/analysis/extractors/notebookExtractor');
const archives = require('../src/main/analysis/extractors/archiveListing');
const documentLlm = require('../src/main/analysis/documentLlm');
const { analyzeDocumentFile } = require('../src/main/analysis/documentAnalysis');

const LLM_OK = { summary: 'ok', category: 'Models', confidence: 0.8, keywords: ['model'] };

describe('documentAnalysis dispatch for the restored file types', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    documentLlm.analyzeTextWithLlama.mockResolvedValue(LLM_OK);
    mockGetOrganizationGuidance.mockResolvedValue('');
  });

  test.each([
    ['.stl', 'extractTextFromStl'],
    ['.obj', 'extractTextFromObj'],
    ['.3mf', 'extractTextFrom3mf'],
    ['.gcode', 'extractTextFromGcode'],
    ['.eps', 'extractTextFromEps']
  ])('%s is read through %s and analyzed as content', async (ext, fn) => {
    cad[fn].mockResolvedValue(`${ext} model metadata text long enough to analyze`);

    const result = await analyzeDocumentFile(`/models/part${ext}`, [{ name: 'Models' }], {
      bypassCache: true
    });

    expect(cad[fn]).toHaveBeenCalledWith(`/models/part${ext}`);
    expect(documentLlm.analyzeTextWithLlama).toHaveBeenCalled();
    expect(documentLlm.analyzeTextWithLlama.mock.calls[0][0]).toContain('model metadata text');
    expect(result.extractionMethod).toBe('content');
  });

  test('.ai is read through extractTextFromAi with a PDF reader injected', async () => {
    cad.extractTextFromAi.mockImplementation(async (filePath, { extractTextFromPdf }) => {
      expect(typeof extractTextFromPdf).toBe('function');
      return 'Adobe Illustrator document with enough metadata text';
    });

    await analyzeDocumentFile('/design/logo.ai', [], { bypassCache: true });

    expect(cad.extractTextFromAi).toHaveBeenCalledTimes(1);
    expect(documentLlm.analyzeTextWithLlama).toHaveBeenCalled();
  });

  test('.psd has no reader and is organized by filename with an honest reason', async () => {
    const result = await analyzeDocumentFile('/design/mockup.psd', [], { bypassCache: true });

    expect(documentLlm.analyzeTextWithLlama).not.toHaveBeenCalled();
    expect(result.extractionMethod).toBe('filename');
    expect(result.fallbackReason).toMatch(/no PSD reader/);
    // Only the name was read: reported as a filename guess (50), not 70.
    expect(result.confidence).toBe(50);
  });

  test('an empty metadata read falls back to the filename instead of calling the model', async () => {
    cad.extractTextFromStl.mockResolvedValue('');

    const result = await analyzeDocumentFile('/models/blank.stl', [], { bypassCache: true });

    expect(documentLlm.analyzeTextWithLlama).not.toHaveBeenCalled();
    expect(result.extractionMethod).toBe('filename');
    expect(result.fallbackReason).toMatch(/no readable metadata/);
  });

  test('.ipynb routes through the notebook reader', async () => {
    notebook.extractTextFromIpynb.mockResolvedValue('Jupyter notebook (Python 3)\n\n# Analysis');

    await analyzeDocumentFile('/work/analysis.ipynb', [], { bypassCache: true });

    expect(notebook.extractTextFromIpynb).toHaveBeenCalledWith('/work/analysis.ipynb');
    expect(documentLlm.analyzeTextWithLlama).toHaveBeenCalled();
  });

  test('.tar and .tgz archives are listed and their entry names become keywords', async () => {
    archives.describeArchive.mockResolvedValue({
      format: 'tar',
      summary: 'TAR archive with 3 entries',
      entryNames: ['invoices/2026-01.pdf', 'invoices/2026-02.pdf', 'notes.txt'],
      totalEntries: 3,
      truncated: false
    });

    const result = await analyzeDocumentFile('/downloads/books.tar', [], { bypassCache: true });

    expect(archives.describeArchive).toHaveBeenCalledWith('/downloads/books.tar');
    expect(result.extractionMethod).toBe('archive');
    expect(result.purpose).toBe('TAR archive with 3 entries');
    expect(result.keywords.length).toBeGreaterThan(0);
    expect(documentLlm.analyzeTextWithLlama).not.toHaveBeenCalled();
  });

  // A zip of .stl parts went to Uncategorized: the category was hardcoded
  // to 'archive' even though the listing showed what the archive held.
  test('an archive of 3D parts is filed with the folder that takes those parts', async () => {
    archives.describeArchive.mockResolvedValue({
      format: 'tar',
      summary: 'TAR archive with 3 entries',
      entryNames: ['parts/', 'parts/grip.stl', 'parts/mount.stl', 'README.txt'],
      totalEntries: 4,
      truncated: false
    });
    const folders = [
      { name: '3D print', description: 'Any .stl, .3mf, .obj or other 3D print file.' },
      { name: 'Financial', description: 'Invoices and statements.' }
    ];

    const result = await analyzeDocumentFile('/downloads/AR+15+foregrip_stls.tar', folders, {
      bypassCache: true
    });

    expect(result.extractionMethod).toBe('archive');
    expect(result.category).toBe('3D print');
    expect(result.confidence).toBe(70);
  });

  // Real downloads from the model sites: one .stl beside preview photos and a
  // licence. No extension held half the entries, so the zip went to
  // Uncategorized. Pictures and readmes accompany the content; they are not it.
  test('a model shipped with preview images and a readme is filed with the models', async () => {
    archives.describeArchive.mockResolvedValue({
      format: 'tar',
      summary: 'TAR archive with 9 entries',
      entryNames: [
        'images/1.jpg',
        'images/2.jpg',
        'images/3.jpg',
        'images/4.jpg',
        'images/5.jpg',
        'images/cover.png',
        'files/holder.stl',
        'LICENSE.txt',
        'README.txt'
      ],
      totalEntries: 9,
      truncated: false
    });
    const folders = [
      { name: '3D print', description: 'Any .stl, .3mf, .obj or other 3D print file.' },
      { name: 'Financial', description: 'Invoices and statements.' }
    ];

    const result = await analyzeDocumentFile('/downloads/holder.tar', folders, {
      bypassCache: true
    });

    expect(result.category).toBe('3D print');
    expect(result.confidence).toBe(70);
  });

  // step + 3mf + f3d: three formats, one folder. Counting per extension saw
  // no majority; counting per folder does.
  test('several model formats in one archive vote for the same folder', async () => {
    archives.describeArchive.mockResolvedValue({
      format: 'tar',
      summary: 'TAR archive with 4 entries',
      entryNames: ['bin.step', 'bin.3mf', 'bin.f3d', 'drawing.pdf'],
      totalEntries: 4,
      truncated: false
    });
    const folders = [
      { name: '3D print', description: 'Any .stl, .3mf, .step or other 3D print file.' }
    ];

    const result = await analyzeDocumentFile('/downloads/bin.tar', folders, {
      bypassCache: true
    });

    expect(result.category).toBe('3D print');
    expect(result.confidence).toBe(70);
  });

  // A zip of shoe models named "..._Complete_Project" went to Work: its build
  // scripts (.py) were just over half the entries, .py alone names no folder,
  // so the archive name was asked instead and "Project" matched Work's
  // "project management". What the archive holds decides first; the name only
  // breaks a tie the entries cannot (a zip of photos named "Photos").
  test('the entries decide before a word in the archive name does', async () => {
    archives.describeArchive.mockResolvedValue({
      format: 'tar',
      summary: 'TAR archive with 9 entries',
      entryNames: [
        'build_upper.py',
        'build_sole.py',
        'build_liner.py',
        'build_tongue.py',
        'build_all.py',
        'STEP/01_Upper.step',
        'STEP/02_Outsole.step',
        'Veil_Right.blend',
        'Start_here.txt'
      ],
      totalEntries: 9,
      truncated: false
    });
    const folders = [
      { name: '3D print', description: 'Any .stl, .3mf, .obj or other 3D print file.' },
      {
        name: 'Work',
        description: 'Anything to do with project management, resumes, task lists.',
        keywords: ['projectmanagement', 'resumes']
      }
    ];

    const result = await analyzeDocumentFile('/downloads/Veil_US10_Complete_Project.tar', folders, {
      bypassCache: true
    });

    expect(result.category).toBe('3D print');
  });

  test('a zip of photos still goes by its name when the photos alone name no folder', async () => {
    archives.describeArchive.mockResolvedValue({
      format: 'tar',
      summary: 'TAR archive with 3 entries',
      entryNames: ['IMG_1.jpg', 'IMG_2.jpg', 'IMG_3.jpg'],
      totalEntries: 3,
      truncated: false
    });
    const folders = [
      {
        name: 'Personal',
        description: 'Family photos and vacation pictures.',
        keywords: ['photos']
      }
    ];

    const result = await analyzeDocumentFile('/downloads/Photos-1-001.tar', folders, {
      bypassCache: true
    });

    expect(result.category).toBe('Personal');
  });

  // 5.5.0 put entries first for every archive, so a zip of PDFs named after a
  // topic folder went to whichever folder takes PDFs. Office documents and
  // text name no subject by their type; for those the archive name leads.
  describe('archives of office documents go by their name first', () => {
    const folders = [
      { name: 'Taxes', description: 'Tax returns and receipts.' },
      { name: 'Work', description: 'Reports and project files.' },
      { name: 'Documents', description: 'PDFs and Word files.' },
      { name: '3D print', description: 'Any .stl, .3mf, .obj or other 3D print file.' }
    ];

    test('a zip of PDFs named after a folder goes to that folder', async () => {
      archives.describeArchive.mockResolvedValue({
        format: 'tar',
        summary: 'TAR archive with 3 entries',
        entryNames: ['W2.pdf', '1099-INT.pdf', 'receipts.pdf'],
        totalEntries: 3,
        truncated: false
      });

      const result = await analyzeDocumentFile('/downloads/Taxes_2024.tar', folders, {
        bypassCache: true
      });

      expect(result.category).toBe('Taxes');
    });

    test('a zip of Word files named after a folder goes to that folder', async () => {
      archives.describeArchive.mockResolvedValue({
        format: 'tar',
        summary: 'TAR archive with 2 entries',
        entryNames: ['q1.docx', 'q2.docx'],
        totalEntries: 2,
        truncated: false
      });

      const result = await analyzeDocumentFile('/downloads/Work_Project_Reports.tar', folders, {
        bypassCache: true
      });

      expect(result.category).toBe('Work');
    });

    test('a zip of PDFs whose name matches no folder still goes by type', async () => {
      archives.describeArchive.mockResolvedValue({
        format: 'tar',
        summary: 'TAR archive with 2 entries',
        entryNames: ['a.pdf', 'b.pdf'],
        totalEntries: 2,
        truncated: false
      });

      const result = await analyzeDocumentFile('/downloads/scan_batch_17.tar', folders, {
        bypassCache: true
      });

      expect(result.category).toBe('Documents');
    });

    test('models still decide before the name', async () => {
      archives.describeArchive.mockResolvedValue({
        format: 'tar',
        summary: 'TAR archive with 2 entries',
        entryNames: ['bracket.stl', 'base.stl'],
        totalEntries: 2,
        truncated: false
      });

      const result = await analyzeDocumentFile('/downloads/Work_bracket.tar', folders, {
        bypassCache: true
      });

      expect(result.category).toBe('3D print');
    });

    // PDFs are the majority here, so the name led and "Work" took a model
    // download; the models are a fair share of it and say more than the name.
    test('models beside a majority of PDF instructions still decide', async () => {
      archives.describeArchive.mockResolvedValue({
        format: 'tar',
        summary: 'TAR archive with 9 entries',
        entryNames: [
          'docs/assembly_1.pdf',
          'docs/assembly_2.pdf',
          'docs/assembly_3.pdf',
          'docs/assembly_4.pdf',
          'docs/licence.pdf',
          'body.stl',
          'lid.stl',
          'hinge.stl',
          'clip.stl'
        ],
        totalEntries: 9,
        truncated: false
      });

      const result = await analyzeDocumentFile('/downloads/Work_enclosure.tar', folders, {
        bypassCache: true
      });

      expect(result.category).toBe('3D print');
    });

    test('one stray model among Word files does not outvote the name', async () => {
      archives.describeArchive.mockResolvedValue({
        format: 'tar',
        summary: 'TAR archive with 6 entries',
        entryNames: ['q1.docx', 'q2.docx', 'q3.docx', 'q4.docx', 'summary.docx', 'logo.stl'],
        totalEntries: 6,
        truncated: false
      });

      const result = await analyzeDocumentFile('/downloads/Work_Project_Reports.tar', folders, {
        bypassCache: true
      });

      expect(result.category).toBe('Work');
    });
  });

  // adm-zip loads the whole file, so zips over the size cap were never listed
  // and a 105 MB zip of two .stl files went to Uncategorized.
  test('a zip is listed from its directory, whatever its size', async () => {
    extractors.listZipEntryNames.mockResolvedValue({
      names: ['bruma_body.stl', 'bruma_lid.stl'],
      totalEntries: 2
    });
    const folders = [{ name: '3D print', description: 'Any .stl file.' }];

    const result = await analyzeDocumentFile('/downloads/Bruma _stls.zip', folders, {
      bypassCache: true
    });

    expect(extractors.listZipEntryNames).toHaveBeenCalledWith('/downloads/Bruma _stls.zip', 1000);
    expect(result.purpose).toBe('ZIP archive with 2 entries');
    expect(result.category).toBe('3D print');
    expect(result.confidence).toBe(70);
  });

  test('a single model in a code archive does not pull the archive into the models folder', async () => {
    archives.describeArchive.mockResolvedValue({
      format: 'tar',
      summary: 'TAR archive with 8 entries',
      entryNames: [
        'fixture.stl',
        'src/a.py',
        'src/b.py',
        'src/c.py',
        'src/d.py',
        'src/e.py',
        'config.json',
        'schema.json'
      ],
      totalEntries: 8,
      truncated: false
    });
    const folders = [{ name: '3D print', description: 'Any .stl file.' }];

    const result = await analyzeDocumentFile('/downloads/mixed.tar', folders, {
      bypassCache: true
    });

    expect(result.category).toBe('archive'); // normalizeCategoryToSmartFolders is identity here
    expect(result.confidence).toBe(50);
  });

  test('an unreadable tar still returns an archive result instead of failing', async () => {
    archives.describeArchive.mockResolvedValue(null);

    const result = await analyzeDocumentFile('/downloads/broken.tgz', [], { bypassCache: true });

    expect(result.extractionMethod).toBe('archive');
    expect(result.purpose).toMatch(/content listing unavailable/);
    // No entry names to draw on: the generic archive keywords stand in.
    expect(result.keywords).toEqual(expect.arrayContaining(['archive', 'tgz']));
  });

  test('.rar keeps the bare archive summary (no permissively licensed reader)', async () => {
    const result = await analyzeDocumentFile('/downloads/photos.rar', [], { bypassCache: true });

    expect(archives.describeArchive).not.toHaveBeenCalled();
    expect(result.purpose).toBe('RAR archive');
    expect(result.keywords).toEqual(expect.arrayContaining(['archive', 'rar']));
  });

  test('an oversize text file is analyzed from its head instead of failing as too large', async () => {
    fs.mkdirSync('/big', { recursive: true });
    fs.writeFileSync('/big/notes.txt', 'x'.repeat(64)); // limit mocked to 16 bytes
    extractors.readTextFileWithEncoding.mockResolvedValue('head of the file text');

    const result = await analyzeDocumentFile('/big/notes.txt', [], { bypassCache: true });

    expect(extractors.readTextFileWithEncoding).toHaveBeenCalledWith('/big/notes.txt', {
      maxBytes: 16
    });
    expect(documentLlm.analyzeTextWithLlama).toHaveBeenCalled();
    expect(result.extractionMethod).toBe('content');
    expect(result.partialContent).toBe(true);
  });

  test('an unchanged file is analyzed again once the organization instructions change', async () => {
    fs.mkdirSync('/guided', { recursive: true });
    fs.writeFileSync('/guided/notes.txt', 'short');
    extractors.readTextFileWithEncoding.mockResolvedValue('short note content here');

    mockGetOrganizationGuidance.mockResolvedValue('Keep notes in Journal.');
    await analyzeDocumentFile('/guided/notes.txt', []);
    await analyzeDocumentFile('/guided/notes.txt', []);
    // Same instructions: the second run comes from the file cache.
    expect(documentLlm.analyzeTextWithLlama).toHaveBeenCalledTimes(1);

    mockGetOrganizationGuidance.mockResolvedValue('Keep notes in Work.');
    await analyzeDocumentFile('/guided/notes.txt', []);

    expect(documentLlm.analyzeTextWithLlama).toHaveBeenCalledTimes(2);
  });

  test('a text file within the limit is read whole', async () => {
    fs.mkdirSync('/small', { recursive: true });
    fs.writeFileSync('/small/notes.txt', 'short');
    extractors.readTextFileWithEncoding.mockResolvedValue('short note content here');

    const result = await analyzeDocumentFile('/small/notes.txt', [], { bypassCache: true });

    expect(extractors.readTextFileWithEncoding).toHaveBeenCalledWith('/small/notes.txt');
    expect(result.partialContent).toBe(false);
  });
});
