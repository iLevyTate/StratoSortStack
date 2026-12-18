/**
 * Settings shows one sidebar category at a time and reopens on the last one
 * used, so a button that opens it about one subject (AI & model settings,
 * "engine unavailable", Help > About) names the category with
 * `openSettings({ scrollToId })`. 5.5.1 shipped the sidebar with those
 * buttons still opening Settings bare, on whatever category was used last.
 * This checks that every scroll target in the renderer is a category id (or
 * an id a category matches), so a rename in SettingsPanel cannot quietly turn
 * one of them back into a plain open.
 */
// fs is mocked (memfs) in the shared jest setup; read the real source files.
const fs = jest.requireActual('fs');
const path = require('path');

const RENDERER_DIR = path.join(__dirname, '../src/renderer');

function listSourceFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.(js|jsx)$/.test(entry.name) ? [full] : [];
  });
}

function settingsCategoryIds() {
  const source = fs.readFileSync(path.join(RENDERER_DIR, 'components/SettingsPanel.jsx'), 'utf8');
  const block = source.match(/const SETTINGS_CATEGORIES = \[([\s\S]*?)\n\];/);
  expect(block).not.toBeNull();
  const ids = new Set([...block[1].matchAll(/\bid: '([\w-]+)'/g)].map((m) => m[1]));
  for (const m of block[1].matchAll(/matchIds: \[([^\]]*)\]/g)) {
    for (const id of m[1].matchAll(/'([\w-]+)'/g)) ids.add(id[1]);
  }
  return ids;
}

test('every Settings deep link names a category that exists', () => {
  const categories = settingsCategoryIds();
  const targets = [];
  for (const file of listSourceFiles(RENDERER_DIR)) {
    const source = fs.readFileSync(file, 'utf8');
    for (const m of source.matchAll(/scrollToId: '([\w-]+)'/g)) {
      targets.push({ file: path.relative(RENDERER_DIR, file), id: m[1] });
    }
  }

  // The About menu item, the Welcome AI button and the search/chat/graph
  // "Open Settings" buttons at least.
  expect(targets.length).toBeGreaterThanOrEqual(3);
  expect(targets.filter(({ id }) => !categories.has(id))).toEqual([]);
});
