/**
 * @live-llm — Vision model analysis on a real image fixture.
 *
 * Run: npm run test:e2e:live-llm -- test/e2e/live-llm/live-llm-vision.spec.js
 * with STRATOSORT_E2E_MODELS_DIR set to a folder of .gguf models; without it
 * the isolated profile has no models and the spec skips.
 */

const { test, expect } = require('@playwright/test');
const fs = require('fs/promises');
const { launchApp, closeApp, waitForAppReady } = require('../helpers/electronApp');
const { STRATO_TEST_FILES, TIMEOUTS } = require('../helpers/testFixtures');
const {
  waitForLoadedVisionModel,
  normalizeAnalysisPayload,
  assertAnalysisRoutingSignal
} = require('../helpers/liveLlm');

const IMAGE_FIXTURE = STRATO_TEST_FILES.pngImage;

test.describe('@live-llm Vision image analysis', () => {
  let app;
  let window;

  test.beforeAll(async () => {
    const result = await launchApp({ localModels: true });
    app = result.app;
    window = result.window;
    await waitForAppReady(window);
  });

  test.afterAll(async () => {
    await closeApp(app);
  });

  test('recognizes colored shapes in a PNG without falling back to the filename', async () => {
    test.setTimeout(TIMEOUTS.VERY_LONG * 2);

    const visionReady = await waitForLoadedVisionModel(window);
    if (!visionReady) {
      test.skip(
        true,
        'No vision model in the profile: set STRATOSORT_E2E_MODELS_DIR to a folder of .gguf models.'
      );
    }

    const image = await fs.readFile(IMAGE_FIXTURE.path);
    expect(image.subarray(0, 8).toString('hex'), 'PNG signature').toBe('89504e470d0a1a0a');

    const analyzed = await window.evaluate(async (imagePath) => {
      try {
        const api = window.electronAPI?.analysis;
        if (!api || typeof api.image !== 'function') {
          return { ok: false, reason: 'analysis.image unavailable' };
        }
        const res = await api.image(imagePath);
        return { ok: true, res };
      } catch (err) {
        return { ok: false, reason: err?.message || String(err) };
      }
    }, IMAGE_FIXTURE.path);

    expect(analyzed.ok, analyzed.reason).toBe(true);
    const analysis = normalizeAnalysisPayload(analyzed.res);
    assertAnalysisRoutingSignal(analysis);

    expect(Boolean(analysis.isFallback || analysis._isFallback), analysis.analysisWarning).toBe(
      false
    );
    // This filename is deliberately opaque. A default category or file-type keywords
    // alone cannot establish that the local vision engine actually read the pixels.
    const visualEvidence = [
      analysis.summary,
      analysis.description,
      analysis.suggestedName,
      analysis.llmSuggestedName,
      ...(Array.isArray(analysis.keywords) ? analysis.keywords : [])
    ].join(' ');
    expect(visualEvidence).toMatch(/shape|geometr|triangle|square|circle|rectangle|polygon/i);
  });
});
