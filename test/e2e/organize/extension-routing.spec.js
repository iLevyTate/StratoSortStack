const { test, expect } = require('@playwright/test');
const fs = require('fs/promises');
const path = require('path');
const {
  launchApp,
  closeApp,
  waitForAppReady,
  createIsolatedE2eUserDataDir
} = require('../helpers/electronApp');
const { createTempDir, cleanupTempDir } = require('../helpers/testFixtures');

test('a saved extension rule survives ranking, preview, move and undo', async () => {
  test.setTimeout(120_000);
  const root = await createTempDir('stratosort-e2e-rule-move-');
  const profile = createIsolatedE2eUserDataDir();
  let app;
  try {
    const inbox = path.join(root, 'inbox');
    const prints = path.join(root, 'Prints');
    for (const dir of [inbox, prints]) await fs.mkdir(dir);
    const settingsPath = path.join(profile, 'settings.json');
    const settings = JSON.parse(await fs.readFile(settingsPath, 'utf8'));
    await fs.writeFile(
      settingsPath,
      JSON.stringify({
        ...settings,
        experienceMode: 'advanced',
        smartFolderWatchEnabled: false,
        downloadWatcherEnabled: false,
        smartFolderRoutingMode: 'auto'
      })
    );
    const launched = await launchApp({ userDataDir: profile });
    app = launched.app;
    const win = launched.window;
    await waitForAppReady(win);

    const folder = { name: 'Prints', path: prints, description: 'Ready to slice .stl meshes' };
    const added = await win.evaluate((data) => window.electronAPI.smartFolders.add(data), folder);
    expect(added.success, added.error).toBe(true);
    const list = () => win.evaluate(() => window.electronAPI.smartFolders.get());
    expect(await list()).toContainEqual(expect.objectContaining(folder));

    // Unsupported files only have metadata. Their destination must still
    // resolve without a model or an embedding index.
    const files = [];
    const content = (name) => `solid ${name}\nendsolid ${name}\n`;
    for (const name of ['bracket.stl', 'plate.stl']) {
      const source = path.join(inbox, name);
      await fs.writeFile(source, content(name));
      files.push({
        name,
        path: source,
        extension: 'stl',
        analysis: { category: 'Uncategorized', confidence: 45, isFallback: true, keywords: ['stl'] }
      });
    }
    const results = await win.evaluate(
      (batch) =>
        window.electronAPI.suggestions.getBatchSuggestions(batch, {
          includeStructureAnalysis: false,
          skipGeneration: true,
          skipImprovementCandidates: true
        }),
      files
    );
    expect(results.success, results.error).toBe(true);
    const entries = results.groups.flatMap((group) => group.files);
    expect(entries).toHaveLength(files.length);
    const operations = files.map((file) => {
      const entry = entries.find((item) => item.path === file.path);
      expect(entry?.suggestion?.folder).toBe(folder.name);
      expect(entry?.suggestion?.path).toBe(prints);
      expect(entry?.needsReview).toBeFalsy();
      return { source: file.path, destination: path.join(entry.suggestion.path, file.name) };
    });

    const batch = (dryRun) =>
      win.evaluate((op) => window.electronAPI.files.performOperation(op), {
        type: 'batch_organize',
        dryRun,
        operations
      });
    const checkFiles = async (moved) => {
      for (const { source, destination } of operations) {
        expect(await fs.readFile(moved ? destination : source, 'utf8')).toBe(
          content(path.basename(source))
        );
        await expect(fs.stat(moved ? source : destination)).rejects.toMatchObject({
          code: 'ENOENT'
        });
      }
    };
    const plan = await batch(true);
    expect(plan.success, plan.error).toBe(true);
    expect(plan.wouldMove.map((op) => op.destination).sort()).toEqual(
      operations.map((op) => op.destination).sort()
    );
    await checkFiles(false);
    const committed = await batch(false);
    expect(committed.success, committed.error).toBe(true);
    await checkFiles(true);
    const undo = await win.evaluate(() => window.electronAPI.undoRedo.undo());
    expect(undo.success, undo.error).toBe(true);
    await checkFiles(false);
    expect(await list()).toContainEqual(expect.objectContaining(folder));
  } finally {
    await closeApp(app, profile);
    await cleanupTempDir(root);
  }
});
