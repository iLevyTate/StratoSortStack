const { expect } = require('@playwright/test');

// The initial folder scan can increment these counters even if the explicit
// reanalysis request is rejected. Check the request and subsequent work separately.
function reanalysisProgress(watcherBefore, watcherStatus) {
  const before = watcherBefore?.status || watcherBefore;
  const after = watcherStatus?.status || watcherStatus;
  const delta = (key) => after?.stats?.[key] - (before?.stats?.[key] ?? 0);
  return {
    processed: delta('filesReanalyzed'),
    pending: after?.queueLength + after?.processingCount + (after?.pendingReanalyzeCount ?? 0),
    errors: delta('errors'),
    dropped: delta('queueDropped')
  };
}

function assertReanalysis(report) {
  const { reanalyze, watcherBefore, watcherStatus, embeddingBefore, embeddingAfter } = report;
  expect(reanalyze?.success, reanalyze?.error || 'Reanalyze all started').toBe(true);
  expect(reanalyze.queued, 'files queued for reanalysis').toBeGreaterThan(0);
  const progress = reanalysisProgress(watcherBefore, watcherStatus);
  expect(progress.processed, 'completed reanalyses since request').toBeGreaterThanOrEqual(
    reanalyze.queued
  );
  expect(progress.pending, 'unfinished watcher work').toBe(0);
  expect(progress.errors, 'new watcher errors').toBe(0);
  expect(progress.dropped, 'new dropped files').toBe(0);
  expect(embeddingAfter?.primary, 'successful new embeddings').toBeGreaterThan(
    embeddingBefore?.primary ?? 0
  );
  expect(embeddingAfter?.error, 'embedding error count').toBe(embeddingBefore?.error ?? 0);
}

module.exports = { reanalysisProgress, assertReanalysis };
