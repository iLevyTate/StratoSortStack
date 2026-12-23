/**
 * Label agreement, end to end through getSuggestionsForFile (routingDecision.js
 * has the rule; this covers where the text matches come from).
 *
 * A content match under the confident bar still routes when the analysis model
 * can answer "Uncategorized", it named the same folder, and the file's own text
 * (OramaVectorService.queryFoldersByFileText) matches that folder confidently.
 */

const mockLlamaService = {
  initialize: jest.fn().mockResolvedValue(undefined),
  getConfig: jest.fn().mockReturnValue({ textModel: 'test-model.gguf' }),
  generateText: jest.fn().mockResolvedValue({ response: '{"suggestions":[]}' })
};

jest.mock('../src/main/services/LlamaService', () => ({
  getInstance: () => mockLlamaService
}));
jest.mock('../src/main/services/PerformanceService', () => ({
  getRecommendedConcurrency: jest.fn().mockResolvedValue({
    maxConcurrent: 1,
    embeddingConcurrency: 3
  })
}));

const OrganizationSuggestionService = require('../src/main/services/organization');

jest.setTimeout(30000);

const ABSTAINS = 'Qwen2.5-7B-Instruct-Q4_K_M.gguf';
const ALWAYS_NAMES_A_FOLDER = 'Llama-3.2-3B-Instruct-Q4_K_M.gguf';

const INVOICES = {
  id: 'invoices',
  name: 'Invoices',
  path: '/Users/example/Library/Invoices',
  description: 'Invoices from vendors.'
};
const RECEIPTS = {
  id: 'receipts',
  name: 'Receipts',
  path: '/Users/example/Library/Receipts',
  description: 'Store and card receipts.'
};
const UNCATEGORIZED = {
  id: 'uncategorized',
  name: 'Uncategorized',
  path: '/Users/example/Library/Uncategorized',
  isDefault: true
};
const FOLDERS = [INVOICES, RECEIPTS, UNCATEGORIZED];

/** @param {{ id: string, name: string, path: string }} folder @param {number} score */
const match = (folder, score) => ({
  folderId: folder.id,
  name: folder.name,
  path: folder.path,
  score
});
/** A folder hit as OramaVectorService.queryFoldersByFileText returns it. */
const textHit = (folder, score) => ({
  id: folder.id,
  score,
  metadata: { path: folder.path, folderName: folder.name }
});

const statement = (model) => ({
  name: 'acme-2026-10.txt',
  extension: 'txt',
  path: '/Users/example/Downloads/acme-2026-10.txt',
  analysis: { category: 'Invoices', keywords: ['acme', 'net 30'], confidence: 80, model }
});

function makeService(textHits) {
  const vectorDb = {
    initialize: jest.fn().mockResolvedValue(true),
    isServerAvailable: jest.fn().mockResolvedValue(true),
    getStats: jest.fn().mockResolvedValue({ files: 120, fileChunks: 300, folders: 3 }),
    upsertFolder: jest.fn().mockResolvedValue({ success: true }),
    upsertFile: jest.fn().mockResolvedValue({ success: true }),
    queryFeedbackMemory: jest.fn().mockResolvedValue([]),
    queryFolders: jest.fn().mockResolvedValue([]),
    queryFiles: jest.fn().mockResolvedValue([]),
    queryFoldersByFileText: jest.fn().mockResolvedValue(textHits)
  };
  const folderMatching = {
    upsertFolderEmbedding: jest.fn().mockResolvedValue({ success: true }),
    upsertFileEmbedding: jest.fn().mockResolvedValue({ success: true }),
    // The summary vector: closest to Invoices, under the 0.55 bar.
    matchVectorToFolders: jest
      .fn()
      .mockResolvedValue([match(INVOICES, 0.46), match(RECEIPTS, 0.41)]),
    matchFileToFolders: jest.fn().mockResolvedValue([]),
    embedText: jest.fn().mockResolvedValue({ vector: new Array(1024).fill(0.1) })
  };
  const settings = {
    get: jest.fn(() => null),
    load: jest.fn().mockResolvedValue({ smartFolderRoutingMode: 'embedding' }),
    save: jest.fn().mockResolvedValue({ success: true })
  };
  const service = new OrganizationSuggestionService({
    vectorDbService: vectorDb,
    folderMatchingService: folderMatching,
    settingsService: settings
  });
  service.userPatterns = new Map();
  service.feedbackHistory = [];
  service.folderUsageStats = new Map();
  return { service, vectorDb };
}

const suggest = (service, file, folders = FOLDERS) =>
  service.getSuggestionsForFile(file, folders, {
    skipSmartFolderEmbeddings: true,
    skipGeneration: true,
    skipImprovementCandidates: true,
    includeStructureAnalysis: false,
    routingModeOverride: 'embedding'
  });

test('routes when the label, the content and the text name the same folder', async () => {
  const { service } = makeService([textHit(RECEIPTS, 0.45), textHit(INVOICES, 0.62)]);

  const result = await suggest(service, statement(ABSTAINS));

  expect(result.needsReview).toBeFalsy();
  expect(result.primary.folder).toBe('Invoices');
  expect(result.routingDecision).toMatchObject({
    basis: 'label_agreement',
    textBest: { folder: 'Invoices', score: 0.62 },
    textRunnerUp: { folder: 'Receipts', score: 0.45 }
  });
  expect(result.explanation).toBe('The analysis and the file\'s meaning both point to "Invoices"');
});

test('needs review when the text is closest to another folder', async () => {
  const { service } = makeService([textHit(RECEIPTS, 0.62), textHit(INVOICES, 0.45)]);

  const result = await suggest(service, statement(ABSTAINS));

  expect(result.needsReview).toBe(true);
  expect(result.primary.folder).toBe('Uncategorized');
  expect(result.routingDecision.textBest).toEqual({ folder: 'Receipts', score: 0.62 });
});

test('a text match to a folder that is no longer a Smart Folder is ignored', async () => {
  const gone = { id: 'gone', name: 'Old invoices', path: '/Users/example/Library/Old invoices' };
  const { service } = makeService([textHit(gone, 0.7), textHit(INVOICES, 0.62)]);

  const result = await suggest(service, statement(ABSTAINS));

  expect(result.routingDecision.basis).toBe('label_agreement');
  expect(result.routingDecision.textBest.folder).toBe('Invoices');
});

test('a weak match skips the text lookup when the model always names a folder', async () => {
  const { service, vectorDb } = makeService([textHit(INVOICES, 0.62)]);

  const result = await suggest(service, statement(ALWAYS_NAMES_A_FOLDER));

  expect(vectorDb.queryFoldersByFileText).not.toHaveBeenCalled();
  expect(result.needsReview).toBe(true);
  expect(result.routingDecision.textBest).toBeNull();
});

test.each([ABSTAINS, ALWAYS_NAMES_A_FOLDER])(
  'checks a summary against the catch-all for %s',
  async (model) => {
    const { service, vectorDb } = makeService([
      textHit(UNCATEGORIZED, 0.61),
      textHit(INVOICES, 0.58)
    ]);
    vectorDb.queryFolders.mockResolvedValue([textHit(INVOICES, 0.59), textHit(RECEIPTS, 0.48)]);

    const result = await suggest(service, statement(model));

    expect(result.needsReview).toBe(true);
    expect(result.primary.folder).toBe('Uncategorized');
    expect(result.routingDecision.reason).toBe('unconfirmed');
    expect(result.explanation).toContain('Invoices');
  }
);

test('the catch-all can contradict a summary even below the first eight text matches', async () => {
  const extras = Array.from({ length: 9 }, (_, i) => ({
    id: `other-${i}`,
    name: `Other ${i}`,
    path: `/library/other-${i}`
  }));
  const folders = [INVOICES, RECEIPTS, ...extras, UNCATEGORIZED];
  const hits = folders.map((folder, i) => textHit(folder, 0.59 - i * 0.004));
  const { service, vectorDb } = makeService([]);
  vectorDb.queryFoldersByFileText.mockImplementation(async (_, k) => hits.slice(0, k));
  vectorDb.queryFolders.mockResolvedValue([textHit(INVOICES, 0.59), textHit(RECEIPTS, 0.48)]);

  const result = await suggest(service, statement(ABSTAINS), folders);

  expect(result.needsReview).toBe(true);
  expect(result.routingDecision.reason).toBe('unconfirmed');
});

test('a failed text lookup leaves the file for review', async () => {
  const { service, vectorDb } = makeService([]);
  vectorDb.queryFoldersByFileText.mockRejectedValue(new Error('index not ready'));

  const result = await suggest(service, statement(ABSTAINS));

  expect(result.needsReview).toBe(true);
});
