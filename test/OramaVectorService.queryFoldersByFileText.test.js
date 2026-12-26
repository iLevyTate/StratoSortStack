/**
 * OramaVectorService.queryFoldersByFileText: Smart Folders ranked against the
 * mean of one file's stored chunk vectors. Uses the real Orama for the chunk
 * collection, because the exact per-file lookup is what keeps another file's
 * chunks out of the mean.
 */

jest.mock('electron', () => ({ app: { getPath: jest.fn(() => 'C:/tmp') } }));

jest.mock('../src/shared/logger', () => ({
  createLogger: () => ({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn()
  })
}));

jest.mock('../src/shared/singletonFactory', () => ({
  createSingletonHelpers: () => ({
    getInstance: jest.fn(),
    createInstance: jest.fn(),
    registerWithContainer: jest.fn(),
    resetInstance: jest.fn()
  })
}));

jest.mock('@orama/plugin-data-persistence', () => ({
  persist: jest.fn(async () => '{}'),
  restore: jest.fn(async () => {
    throw new Error('restore not available in test');
  })
}));

jest.mock('../src/main/llamaUtils', () => ({
  getEmbeddingModel: jest.fn(() => 'nomic-embed-text-v1.5-Q8_0.gguf'),
  loadLlamaConfig: jest.fn().mockResolvedValue({
    selectedEmbeddingModel: 'nomic-embed-text-v1.5-Q8_0.gguf'
  }),
  getLlamaService: jest.fn(() => null)
}));

const { create, insert } = require('@orama/orama');
const { OramaVectorService } = require('../src/main/services/OramaVectorService');

const FILE_A = 'file:C:\\Users\\example\\Documents\\report.pdf';
const FILE_B = 'file:C:\\Users\\example\\Documents\\invoice.pdf';
const FOLDER_HITS = [{ id: 'finance', score: 0.6, metadata: { folderName: 'Finance' } }];

/** @param {Record<string, (number[] | null)[]>} chunksByFile vectors kept beside the index, per file */
async function makeService(chunksByFile) {
  const db = await create({
    schema: {
      id: 'string',
      embedding: 'vector[3]',
      fileId: 'string',
      chunkIndex: 'number',
      content: 'string',
      startOffset: 'number',
      endOffset: 'number'
    }
  });
  const service = new OramaVectorService();
  service.initialize = jest.fn().mockResolvedValue();
  service._databases.fileChunks = db;
  service.queryFoldersByEmbedding = jest.fn().mockResolvedValue(FOLDER_HITS);
  for (const [fileId, vectors] of Object.entries(chunksByFile)) {
    for (const [index, vector] of vectors.entries()) {
      const id = `chunk:${fileId}:${index}`;
      await insert(db, {
        id,
        embedding: [0, 0, 0],
        fileId,
        chunkIndex: index,
        content: `text ${index}`,
        startOffset: 0,
        endOffset: 6
      });
      if (vector) service._chunkVectorStore().set(id, vector);
    }
  }
  return service;
}

describe('OramaVectorService.queryFoldersByFileText', () => {
  test("ranks folders against the unit mean of the file's own chunk vectors", async () => {
    const service = await makeService({
      [FILE_A]: [
        [1, 0, 0],
        [0, 1, 0]
      ],
      [FILE_B]: [[0, 0, 1]]
    });

    const result = await service.queryFoldersByFileText(FILE_A, 4);

    expect(result).toBe(FOLDER_HITS);
    const [vector, topK] = service.queryFoldersByEmbedding.mock.calls[0];
    expect(topK).toBe(4);
    expect(vector[0]).toBeCloseTo(Math.SQRT1_2);
    expect(vector[1]).toBeCloseTo(Math.SQRT1_2);
    // The other file's chunk is not part of it.
    expect(vector[2]).toBe(0);
  });

  test('skips a chunk whose vector is missing or a different size', async () => {
    const service = await makeService({ [FILE_A]: [[0, 2, 0], null, [1, 1]] });

    await service.queryFoldersByFileText(FILE_A);

    expect(service.queryFoldersByEmbedding.mock.calls[0][0]).toEqual([0, 1, 0]);
  });

  test('is empty, with no folder query, for a file without chunk vectors', async () => {
    const service = await makeService({ [FILE_B]: [[0, 0, 1]], [FILE_A]: [null] });

    expect(await service.queryFoldersByFileText(FILE_A)).toEqual([]);
    expect(
      await service.queryFoldersByFileText('file:C:\\Users\\example\\Documents\\absent.pdf')
    ).toEqual([]);
    expect(service.queryFoldersByEmbedding).not.toHaveBeenCalled();
  });

  test('is empty when the folder query fails', async () => {
    const service = await makeService({ [FILE_A]: [[1, 0, 0]] });
    service.queryFoldersByEmbedding.mockRejectedValue(new Error('index not ready'));

    expect(await service.queryFoldersByFileText(FILE_A)).toEqual([]);
  });
});
