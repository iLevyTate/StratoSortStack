/**
 * useOrganizeSuggestions (D1): Organize ranks destinations through the
 * suggestion engine, in chunks, without text generation, once per file.
 */

import { renderHook, act, waitFor } from '@testing-library/react';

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

const {
  useOrganizeSuggestions,
  RANKING_OPTIONS,
  SUGGESTION_CHUNK_SIZE,
  toSuggestionFile
} = require('../src/renderer/phases/organize/useOrganizeSuggestions');
const { _resetServicesReadyForTests } = require('../src/renderer/utils/servicesReady');

const FOLDERS = [{ id: 'fin', name: 'Finance', path: '/Library/Finance' }];

function makeFiles(count, prefix = 'doc') {
  return Array.from({ length: count }, (_, i) => ({
    path: `/in/${prefix}-${i}.pdf`,
    name: `${prefix}-${i}.pdf`,
    analysis: { category: 'Finance', extractedText: 'x'.repeat(1000) }
  }));
}

function respondFinance(files) {
  return {
    success: true,
    groups: [
      {
        folder: 'Finance',
        path: '/Library/Finance',
        files: files.map((f) => ({
          ...f,
          suggestion: {
            folder: 'Finance',
            path: '/Library/Finance',
            folderId: 'fin',
            isSmartFolder: true,
            source: 'semantic'
          },
          alternatives: [],
          confidence: 0.8,
          explanation: 'This file\'s meaning matches "Finance"'
        }))
      }
    ]
  };
}

let getBatchSuggestions;

beforeEach(() => {
  _resetServicesReadyForTests();
  getBatchSuggestions = jest.fn(async (files) => respondFinance(files));
  global.window = global.window || {};
  global.window.electronAPI = { suggestions: { getBatchSuggestions } };
});

test('waits for startup before ranking, so early files are not stuck on name matching', async () => {
  // Before main's services are up the handler answers success:false, and the
  // files were already marked requested: they kept name matching (and lost
  // their review holds) for the whole visit.
  let finishStartup = () => {};
  global.window.electronAPI.system = {
    waitForServices: jest.fn(
      () =>
        new Promise((resolve) => {
          finishStartup = resolve;
        })
    )
  };
  const files = makeFiles(2, 'early');
  const { result } = renderHook(() => useOrganizeSuggestions(files, FOLDERS));

  await act(async () => {});
  expect(getBatchSuggestions).not.toHaveBeenCalled();
  // The ranking is still to come, so the screen says it is checking.
  expect(result.current.isRanking).toBe(true);

  await act(async () => {
    finishStartup({ success: true, state: 'ready' });
  });
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(2));
  expect(getBatchSuggestions).toHaveBeenCalledTimes(1);
  expect(result.current.isRanking).toBe(false);
});

test('a failed startup leaves name matching and stops saying it is checking', async () => {
  global.window.electronAPI.system = {
    waitForServices: jest.fn(async () => ({ success: true, state: 'failed' }))
  };
  const { result } = renderHook(() => useOrganizeSuggestions(makeFiles(1, 'failed'), FOLDERS));

  await waitFor(() => expect(result.current.isRanking).toBe(false));
  expect(getBatchSuggestions).not.toHaveBeenCalled();
});

test('keeps files that need review, including unassigned ones', async () => {
  const files = makeFiles(2, 'review');
  getBatchSuggestions.mockImplementation(async () => ({
    success: true,
    groups: [],
    unassigned: [
      {
        ...files[0],
        suggestion: null,
        alternatives: [],
        confidence: 0,
        explanation: 'No Smart Folder matched this file.',
        needsReview: true,
        routingDecision: { reason: 'no_match' }
      }
    ]
  }));
  const { result } = renderHook(() => useOrganizeSuggestions(files, FOLDERS));

  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(1));
  const entry = result.current.suggestionsByPath.get('/in/review-0.pdf');
  expect(entry.needsReview).toBe(true);
  expect(entry.folder).toBeNull();
  expect(entry.reviewReason).toBe('no_match');
  expect(entry.explanation).toBe('No Smart Folder matched this file.');
  await waitFor(() => expect(result.current.isRanking).toBe(false));
});

test('fetches in chunks with generation and improvement candidates off', async () => {
  const files = makeFiles(SUGGESTION_CHUNK_SIZE + 5);
  const { result } = renderHook(() => useOrganizeSuggestions(files, FOLDERS));

  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(files.length));
  expect(getBatchSuggestions).toHaveBeenCalledTimes(2);
  expect(getBatchSuggestions.mock.calls[0][0]).toHaveLength(SUGGESTION_CHUNK_SIZE);
  expect(getBatchSuggestions.mock.calls[1][0]).toHaveLength(5);
  for (const call of getBatchSuggestions.mock.calls) {
    expect(call[1]).toEqual({
      includeStructureAnalysis: false,
      skipGeneration: true,
      skipImprovementCandidates: true
    });
  }
  expect(RANKING_OPTIONS.skipGeneration).toBe(true);

  const entry = result.current.suggestionsByPath.get('/in/doc-0.pdf');
  expect(entry.folder).toBe('Finance');
  expect(entry.confidence).toBe(0.8);
  expect(entry.explanation).toMatch(/Finance/);
  await waitFor(() => expect(result.current.isRanking).toBe(false));
});

test('a new array of the same files does not refetch; a new file fetches only itself', async () => {
  const files = makeFiles(3);
  const { result, rerender } = renderHook(({ list }) => useOrganizeSuggestions(list, FOLDERS), {
    initialProps: { list: files }
  });
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(3));
  expect(getBatchSuggestions).toHaveBeenCalledTimes(1);

  // Every Redux update hands the hook a fresh array; an edit changes analysis.
  rerender({
    list: files.map((f) => ({ ...f, analysis: { ...f.analysis, category: 'Taxes' } }))
  });
  await act(async () => {});
  expect(getBatchSuggestions).toHaveBeenCalledTimes(1);

  const added = makeFiles(1, 'new');
  rerender({ list: [...files, ...added] });
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(4));
  expect(getBatchSuggestions).toHaveBeenCalledTimes(2);
  expect(getBatchSuggestions.mock.calls[1][0].map((f) => f.path)).toEqual(['/in/new-0.pdf']);
});

test('reanalyzing the same path replaces its old destination without reranking edits or siblings', async () => {
  const files = makeFiles(2).map((f) => ({ ...f, analyzedAt: '2026-12-01T12:00:00Z' }));
  const { result, rerender } = renderHook(({ list }) => useOrganizeSuggestions(list, FOLDERS), {
    initialProps: { list: files }
  });
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(2));
  const edited = {
    ...files[1],
    analysis: { ...files[1].analysis, category: 'Taxes', userCategory: 'Taxes' }
  };
  const replacement = { ...files[0], analyzedAt: '2026-12-02T12:00:00Z' };
  let finish;
  getBatchSuggestions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  );
  rerender({ list: [replacement, edited] });
  expect(getBatchSuggestions).toHaveBeenCalledTimes(2);
  expect(getBatchSuggestions.mock.calls[1][0].map((f) => f.path)).toEqual([replacement.path]);
  expect(result.current.suggestionsByPath.has(replacement.path)).toBe(false);
  expect(result.current.suggestionsByPath.get(edited.path).folder).toBe('Finance');
  await act(async () =>
    finish({
      success: true,
      groups: [],
      unassigned: [{ path: replacement.path, needsReview: true }]
    })
  );
  expect(result.current.suggestionsByPath.get(replacement.path).needsReview).toBe(true);
});

test('a late response cannot replace a more recent analysis of the same file', async () => {
  let completeOld;
  const files = makeFiles(1);
  getBatchSuggestions.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        completeOld = resolve;
      })
  );
  getBatchSuggestions.mockResolvedValueOnce({
    success: true,
    groups: [],
    unassigned: [{ path: files[0].path, needsReview: true }]
  });
  const { result, rerender } = renderHook(({ list }) => useOrganizeSuggestions(list, FOLDERS), {
    initialProps: { list: files }
  });
  await waitFor(() => expect(getBatchSuggestions).toHaveBeenCalledTimes(1));
  rerender({ list: [{ ...files[0], analyzedAt: '2026-12-02T12:00:00Z' }] });
  await act(async () => completeOld(respondFinance(files)));
  expect(result.current.suggestionsByPath.get(files[0].path).needsReview).toBe(true);
  expect(result.current.isRanking).toBe(false);
});

test('removing and adding a file again invalidates the previous ranking', async () => {
  const files = makeFiles(1);
  const { result, rerender } = renderHook(({ list }) => useOrganizeSuggestions(list, FOLDERS), {
    initialProps: { list: files }
  });
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(1));
  rerender({ list: [] });
  expect(result.current.suggestionsByPath.size).toBe(0);
  rerender({ list: files });
  await waitFor(() => expect(result.current.isRanking).toBe(false));
  expect(getBatchSuggestions).toHaveBeenCalledTimes(2);
});

test('changing the smart folders ranks everything again', async () => {
  const files = makeFiles(2);
  const { result, rerender } = renderHook(({ folders }) => useOrganizeSuggestions(files, folders), {
    initialProps: { folders: FOLDERS }
  });
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(2));

  rerender({ folders: [...FOLDERS, { id: 'tax', name: 'Taxes', path: '/Library/Taxes' }] });
  await waitFor(() => expect(getBatchSuggestions).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(2));
});

test('rewording a folder description ranks everything again, with no reanalysis', async () => {
  const files = makeFiles(2);
  const { result, rerender } = renderHook(({ folders }) => useOrganizeSuggestions(files, folders), {
    initialProps: { folders: FOLDERS }
  });
  await waitFor(() => expect(result.current.suggestionsByPath.size).toBe(2));
  expect(getBatchSuggestions).toHaveBeenCalledTimes(1);

  rerender({ folders: [{ ...FOLDERS[0], description: 'Invoices and bank statements' }] });
  await waitFor(() => expect(getBatchSuggestions).toHaveBeenCalledTimes(2));

  // Same wording in a fresh array is not a change.
  rerender({ folders: [{ ...FOLDERS[0], description: 'Invoices and bank statements' }] });
  await waitFor(() => expect(result.current.isRanking).toBe(false));
  expect(getBatchSuggestions).toHaveBeenCalledTimes(2);
});

test('a failed chunk leaves those files unranked instead of throwing', async () => {
  getBatchSuggestions.mockRejectedValueOnce(new Error('timeout'));
  const files = makeFiles(2);
  const { result } = renderHook(() => useOrganizeSuggestions(files, FOLDERS));
  await waitFor(() => expect(result.current.isRanking).toBe(false));
  expect(result.current.suggestionsByPath.size).toBe(0);
});

test('no smart folders, no API: nothing is fetched', async () => {
  renderHook(() => useOrganizeSuggestions(makeFiles(2), []));
  await act(async () => {});
  expect(getBatchSuggestions).not.toHaveBeenCalled();

  global.window.electronAPI = {};
  renderHook(() => useOrganizeSuggestions(makeFiles(2), FOLDERS));
  await act(async () => {});
  expect(getBatchSuggestions).not.toHaveBeenCalled();
});

test('the IPC payload drops full text and keeps what the engine reads', () => {
  const payload = toSuggestionFile({
    path: '/in/a.pdf',
    name: 'a.pdf',
    size: 10,
    analysis: {
      category: 'Finance',
      keywords: ['tax'],
      extractedText: 'long',
      // A text preview with a path and quotes in it: the preload sanitizer
      // took it for a file path and blanked it.
      rawText: 'See "C:\\Users\\me\\taxes.pdf" for details',
      transcript: 'long'
    }
  });
  expect(payload).toEqual({
    path: '/in/a.pdf',
    name: 'a.pdf',
    extension: 'pdf',
    size: 10,
    analysis: { category: 'Finance', keywords: ['tax'] }
  });
});
