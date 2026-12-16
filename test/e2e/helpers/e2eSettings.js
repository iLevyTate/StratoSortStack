/**
 * E2E helpers: Settings panel (Advanced mode, sidebar categories).
 * Backup, graph tab, and model tuning are hidden in Simple experience mode.
 * Settings shows one sidebar category at a time; the panel remembers the last
 * one, so helpers select the category they need rather than assume one.
 */

const { NavigationPage } = require('./pageObjects');
const {
  dismissModelSetupWizard,
  focusAppForKeyboardShortcuts,
  safeWaitForTimeout
} = require('./electronApp');

async function ensureAdvancedExperienceMode(window) {
  if (typeof window.evaluate !== 'function') return;
  if (typeof window.isClosed === 'function' && window.isClosed()) return;
  // The first-run model wizard auto-opens ~2s after app-ready and its overlay
  // would swallow the focus click below (and the later search-shortcut / tab
  // interactions in the calling specs). Skip it before touching the chrome.
  await dismissModelSetupWizard(window);
  await focusAppForKeyboardShortcuts(window);
  try {
    await window.evaluate(async () => {
      if (typeof window.electronAPI?.settings?.update !== 'function') return;
      await window.electronAPI.settings.update('experienceMode', 'advanced');
    });
  } catch {
    return;
  }
  await safeWaitForTimeout(window, 400);
}

async function openSettingsAdvancedUI(window) {
  // Skip the first-run model wizard before opening Settings; its overlay would
  // otherwise intercept the Settings button click.
  await dismissModelSetupWizard(window);
  const nav = new NavigationPage(window);
  await nav.openSettings();
  await safeWaitForTimeout(window, 450);
  // The Simple / Advanced switch lives in the General category.
  await openSettingsCategory(window, 'General');
  const advanced = window.locator('button:has-text("Advanced")').first();
  if (await advanced.isVisible().catch(() => false)) {
    await advanced.click();
    await safeWaitForTimeout(window, 350);
  }
}

/**
 * Select a Settings sidebar category by its label (e.g. 'AI configuration',
 * 'Application', 'MCP server'). No-op when the category is not offered
 * (Diagnostics in Simple mode).
 */
async function openSettingsCategory(window, label) {
  const button = window
    .locator('nav[aria-label="Settings sections"] button')
    .filter({ hasText: label })
    .first();
  if (await button.isVisible().catch(() => false)) {
    await button.click();
    await safeWaitForTimeout(window, 300);
  }
}

module.exports = {
  ensureAdvancedExperienceMode,
  openSettingsAdvancedUI,
  openSettingsCategory
};
