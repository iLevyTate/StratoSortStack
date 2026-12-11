/**
 * The analysis records which model wrote it. Routing trusts a folder label only
 * from a model that can answer "Uncategorized" (modelRegistry labelsCanAbstain),
 * and the model that analyzed a file may not be the one selected later.
 */

const { buildAnalysisFromModelJson } = require('../src/main/analysis/modelAnalysisResult');

const quiet = { info: jest.fn(), warn: jest.fn(), debug: jest.fn() };

const build = (context) =>
  buildAnalysisFromModelJson(
    { category: 'Finance', keywords: ['budget'], confidence: 80 },
    { originalFileName: 'budget.txt', smartFolders: [], logger: quiet, ...context }
  );

describe('buildAnalysisFromModelJson: model', () => {
  test('keeps the model that produced the analysis', () => {
    expect(build({ provider: 'local', model: 'Qwen2.5-7B-Instruct-Q4_K_M.gguf' }).model).toBe(
      'Qwen2.5-7B-Instruct-Q4_K_M.gguf'
    );
  });

  test('leaves it unset when the caller does not know it', () => {
    expect(build({ provider: 'local' }).model).toBeUndefined();
  });
});
