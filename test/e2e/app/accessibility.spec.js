/**
 * Accessibility E2E Tests (axe-core, real renderer)
 *
 * Runs axe against the fully-composed app in a real Electron/Chromium renderer,
 * where layout and color exist — so this pass catches what the jsdom unit audits
 * (test/a11y/uiComponents.a11y.test.js) cannot: color-contrast, focus order,
 * landmark composition, and cross-component interactions on real screens.
 *
 * Gate policy (warn -> error ratchet, matching jsx-a11y / promise rules in the
 * repo): CRITICAL and SERIOUS violations FAIL the test (ratcheted 2026-07-02;
 * the audited screens carry zero violations of any impact). MODERATE and below
 * are logged as warnings, except the rules in HARD_FAIL_RULES which fail at
 * any impact.
 *
 * This spec is model-free (no LLM/model downloads) and mirrors the smoke specs,
 * so it is eligible to join the `e2e-smoke` job's explicit spec list in
 * .github/workflows/ci.yml once it has gone green once on CI.
 *
 * Run: npm run test:e2e -- test/e2e/app/accessibility.spec.js
 */

const { test, expect } = require('@playwright/test');
const { AxeBuilder } = require('@axe-core/playwright');
const {
  launchApp,
  closeApp,
  waitForAppReady,
  dismissModelSetupWizard,
  openModelSetupWizardOffline,
  readAppSessionLogs,
  BACKGROUND_DOWNLOAD_DECLINED_LOG,
  BACKGROUND_DOWNLOAD_STARTED_LOG
} = require('../helpers/electronApp');
const { NavigationPage } = require('../helpers/pageObjects');
const { PHASES } = require('../helpers/testFixtures');
const { pressOpenSearchShortcut } = require('../helpers/e2eShortcuts');
const { createSyntheticFiles, seedAnalyzedFiles } = require('../helpers/seedState');

// Impacts that FAIL the test. Ratcheted critical → critical+serious on
// 2026-07-02 when every audited screen (incl. dark/light themes, search modal,
// first-run wizard) measured zero violations of any impact.
const HARD_FAIL_IMPACTS = new Set(['critical', 'serious']);

// Rules that FAIL the test at ANY impact — ratcheted once their last offender
// was fixed so they can never regress (U-008 nav status dot, U-009 tooltip
// clone, U-010 gray-400/500/600 contrast token lift, U-013 discover heading
// hierarchy).
const HARD_FAIL_RULES = new Set([
  'aria-prohibited-attr',
  'aria-tooltip-name',
  'color-contrast',
  'heading-order'
]);

/**
 * Run axe on the current page state and split violations by severity.
 * Logs every violation (so CI output is the backlog), then asserts that none
 * of the hard-fail-impact violations are present.
 */
async function auditCurrentScreen(window, label) {
  // setLegacyMode injects axe directly into the page under test instead of
  // spinning up a second helper page via browserContext.newPage(). Electron's
  // CDP rejects Target.createTarget, so without legacy mode analyze() throws
  // ("context.newPage is not supported") before evaluating any DOM.
  const { violations } = await new AxeBuilder({ page: window }).setLegacyMode(true).analyze();

  const summarize = (v) =>
    `[${v.impact || 'n/a'}] ${v.id} (${v.nodes.length} node${v.nodes.length === 1 ? '' : 's'}): ${v.help}`;

  if (violations.length > 0) {
    console.warn(
      `[a11y][${label}] ${violations.length} axe violation(s):\n  ${violations
        .map(summarize)
        .join('\n  ')}`
    );
    // A11Y_VERBOSE=1 dumps per-node targets + failure data (e.g. the exact
    // fg/bg colors behind a color-contrast hit) for triage.
    if (process.env.A11Y_VERBOSE) {
      for (const v of violations) {
        for (const node of v.nodes.slice(0, 15)) {
          const detail = (node.any || [])
            .concat(node.all || [])
            .map((c) => c.message)
            .join(' | ');
          console.warn(`[a11y][${label}][${v.id}] ${node.target.join(' ')}\n    ${detail}`);
        }
      }
    }
  } else {
    console.log(`[a11y][${label}] no violations`);
  }

  const blocking = violations.filter(
    (v) => HARD_FAIL_IMPACTS.has(v.impact) || HARD_FAIL_RULES.has(v.id)
  );
  expect(
    blocking,
    `[a11y][${label}] blocking (${[...HARD_FAIL_IMPACTS].join('/')} impact or ${[
      ...HARD_FAIL_RULES
    ].join('/')} rule) violations:\n${blocking.map((v) => summarize(v)).join('\n')}`
  ).toEqual([]);
}

test.describe('Accessibility (axe)', () => {
  let app;
  let window;
  let nav;

  test.beforeEach(async () => {
    const result = await launchApp();
    app = result.app;
    window = result.window;
    await waitForAppReady(window);
    // The default profile carries the limited-AI seed, so the first-run model
    // wizard never auto-opens and this returns at once. It stays as a guard: an
    // open wizard overlay would block phase navigation and the Settings dialog
    // audited below, and skew the baseline a11y snapshot.
    await dismissModelSetupWizard(window);
    nav = new NavigationPage(window);
  });

  test.afterEach(async () => {
    await closeApp(app);
  });

  test('initial screen has no critical violations', async () => {
    await auditCurrentScreen(window, 'initial');
  });

  test('Setup phase has no critical violations', async () => {
    await nav.goToPhase(PHASES.SETUP);
    await window.waitForTimeout(500);
    await auditCurrentScreen(window, 'setup');
  });

  test('Discover phase has no critical violations', async () => {
    await nav.goToPhase(PHASES.DISCOVER);
    await window.waitForTimeout(500);
    await auditCurrentScreen(window, 'discover');
  });

  test('Settings dialog has no critical violations', async () => {
    await nav.openSettings();
    const dialog = window.locator('[role="dialog"]');
    await expect(dialog.first()).toBeVisible({ timeout: 5000 });
    await window.waitForTimeout(300);
    await auditCurrentScreen(window, 'settings');
  });

  test('Organize phase has no critical violations', async () => {
    // Organize opens only from Discover, and only once a file is analyzed.
    // Seed one analyzed file (real analysis needs a model), then step through
    // Discover the way a user does. This audits the review queue with that
    // file in it: the file grid, bulk actions and the move bar.
    const files = createSyntheticFiles(app, ['a11y-quarterly-budget.txt']);
    await seedAnalyzedFiles(window, files);
    await nav.goToPhase(PHASES.DISCOVER);
    await nav.goToPhase(PHASES.ORGANIZE);
    await window.waitForTimeout(500);
    await auditCurrentScreen(window, 'organize');
  });

  test('Search modal has no critical violations', async () => {
    await pressOpenSearchShortcut(window);
    const searchInput = window
      .locator(
        'input[type="search"], input[placeholder*="Search"], input[placeholder*="Describe"], [role="combobox"][aria-label*="Search"]'
      )
      .first();
    await expect(searchInput).toBeVisible({ timeout: 5000 });
    await window.waitForTimeout(500);
    await auditCurrentScreen(window, 'search-modal');
  });

  // Dark/light palettes were previously unaudited — the four base screens above
  // all run in the default theme, so color-contrast regressions in the other
  // palettes were invisible to this gate.
  async function switchTheme(theme) {
    const opened = await nav.openSettings();
    expect(opened).toBeTruthy();
    const expandAll = window.locator('button[aria-label="Expand all settings sections"]').first();
    if (await expandAll.isVisible().catch(() => false)) {
      await expandAll.click();
    }
    const themeButton = window
      .getByRole('group', { name: 'App color theme' })
      .getByRole('button', { name: theme });
    await expect(themeButton).toBeVisible({ timeout: 5000 });
    await themeButton.click();
    await expect(themeButton).toHaveAttribute('aria-pressed', 'true', { timeout: 5000 });
    await window.keyboard.press('Escape');
    await window.waitForTimeout(400);
  }

  for (const theme of ['Dark', 'Light']) {
    test(`initial screen in ${theme} theme has no critical violations`, async () => {
      await switchTheme(theme);
      await auditCurrentScreen(window, `initial-${theme.toLowerCase()}`);
    });

    // The first screen alone missed light-theme contrast failures further in:
    // a success count on Discover (3.0:1) and the blue "Select all" on
    // Organize (3.8:1). Each phase with a file in it, in each palette.
    test(`Discover, Organize and Settings in ${theme} theme have no critical violations`, async () => {
      const files = createSyntheticFiles(app, ['a11y-theme-budget.txt', 'a11y-theme-notes.txt']);
      await seedAnalyzedFiles(window, files);
      await switchTheme(theme);
      const label = theme.toLowerCase();
      await nav.goToPhase(PHASES.DISCOVER);
      await window.waitForTimeout(500);
      await auditCurrentScreen(window, `discover-${label}`);
      await nav.goToPhase(PHASES.ORGANIZE);
      await window.waitForTimeout(500);
      await auditCurrentScreen(window, `organize-${label}`);
      await nav.openSettings();
      await expect(window.locator('[role="dialog"]').first()).toBeVisible({ timeout: 5000 });
      await window.waitForTimeout(300);
      await auditCurrentScreen(window, `settings-${label}`);
    });
  }
});

test.describe('Accessibility (axe) — first-run wizard', () => {
  let app;
  let window;

  test.beforeEach(async () => {
    // Default (seeded) profile: background setup never downloads a model.
    // openModelSetupWizardOffline then brings the wizard up without ever
    // letting a download start (see its JSDoc in electronApp.js).
    const result = await launchApp();
    app = result.app;
    window = result.window;
    await waitForAppReady(window);
  });

  test.afterEach(async () => {
    await closeApp(app);
  });

  test('Model setup wizard has no critical violations', async () => {
    await openModelSetupWizardOffline(app, window);
    const wizard = window.getByRole('dialog', { name: /set up on-device ai/i });
    await expect(wizard).toBeVisible({ timeout: 15000 });
    await window.waitForTimeout(300);
    await auditCurrentScreen(window, 'model-setup-wizard');

    // Network-free invariant: background setup declined its one download
    // check, and no model download is running.
    const logs = readAppSessionLogs(app.__e2eUserData);
    expect(logs).toContain(BACKGROUND_DOWNLOAD_DECLINED_LOG);
    expect(logs).not.toContain(BACKGROUND_DOWNLOAD_STARTED_LOG);
    const downloadStatus = await window.evaluate(() =>
      window.electronAPI.llama.getDownloadStatus()
    );
    expect((downloadStatus?.status ?? downloadStatus)?.active).toBe(0);
  });
});
