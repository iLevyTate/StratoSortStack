/** @jest-environment node */

const fs = jest.requireActual('node:fs');
const path = require('node:path');
const RendererHtmlPlugin = require('../scripts/renderer-html-plugin');

const template = fs.readFileSync(path.resolve(__dirname, '../src/renderer/index.html'), 'utf8');

function emit(files) {
  return RendererHtmlPlugin.render(template, files);
}

test('renderer preserves the CSP-protected splash and loads only initial assets in order', () => {
  const html = emit(['vendor.js', 'styles.css', 'renderer.js', 'renderer.js.map']);
  const original = template.replace(/\r\n/g, '\n');
  const injected = [
    '<script defer src="./vendor.js"></script>',
    '<link rel="stylesheet" href="./styles.css">',
    '<script defer src="./renderer.js"></script>'
  ].join('\n    ');
  expect(html).toBe(original.replace('</head>', `${injected}\n  </head>`));
});

test('development builds can omit the extracted stylesheet', () => {
  const html = emit(['renderer.js']);
  expect(html).toContain('<script defer src="./renderer.js"></script>');
  expect(html).not.toMatch(/<link\b[^>]*\brel="stylesheet"/i);
});

test('webpack reports a missing entry instead of shipping a blank renderer', () => {
  expect(() => emit(['other.js'])).toThrow('Missing renderer entry');
});

test.each(['../unrelated.js', 'https://outside.invalid/run.js', 'bad" onload="bad.js'])(
  'does not inject an unexpected asset name %s',
  (name) => {
    expect(() => emit([name, 'renderer.js'])).toThrow('Invalid renderer asset');
  }
);

test('uses the same splash bytes after a Windows checkout', () => {
  const windows = template.replace(/\r?\n/g, '\r\n');
  expect(RendererHtmlPlugin.render(windows, ['renderer.js'])).toBe(emit(['renderer.js']));
});
