/** @jest-environment node */

const { execFileSync } = require('node:child_process');
const path = require('node:path');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const webpackConfig = require('../webpack.config');

test('webpack error formatting and SVG inlining accept the patched selector parser', () => {
  const program = String.raw`
    const assert = require('node:assert/strict');
    const { createRequire } = require('node:module');

    const requireForHtml = createRequire(require.resolve('html-webpack-plugin'));
    const PrettyError = requireForHtml('pretty-error');
    const formatted = new PrettyError().withoutColors().render(new Error('Example build error'));
    assert.match(formatted, /Example build error/);

    const requireForSvgr = createRequire(require.resolve('@svgr/webpack'));
    const requireForSvgPlugin = createRequire(requireForSvgr.resolve('@svgr/plugin-svgo'));
    const { optimize } = requireForSvgPlugin('svgo');
    const source = '<svg xmlns="http://www.w3.org/2000/svg"><style>g .mark{fill:red}</style><g><path class="mark" d="M0 0h5v5z"/></g></svg>';
    const output = optimize(source, { plugins: ['inlineStyles'] });
    assert.match(output.data, /style="fill:red"/);
  `;

  execFileSync(process.execPath, ['-e', program], { cwd: path.resolve(__dirname, '..') });
});

test('the production renderer keeps its shell stylesheet and separates additional CSS chunks', () => {
  const config = webpackConfig({}, { mode: 'production' });
  const stylesheet = config.plugins.find((plugin) => plugin instanceof MiniCssExtractPlugin);

  expect(stylesheet.options.filename({ chunk: { name: 'renderer' } })).toBe('styles.css');
  expect(stylesheet.options.filename({ chunk: { name: 'flow-vendor' } })).toBe('styles.[id].css');
  expect(stylesheet.options.chunkFilename).toBe('styles.[id].css');
});

test('production PostCSS minifies without retaining stylesheet comments', () => {
  const program = String.raw`
    const assert = require('node:assert/strict');
    const postcss = require('postcss');
    const cssnano = require('cssnano');
    const config = require('./postcss.config');
    const css = '/*! important comment */ .number { color: #ffffff; } /* ordinary comment */';
    const result = postcss([cssnano(config.plugins.cssnano)]).process(css, { from: undefined });
    assert.equal(result.css, '.number{color:#fff}');
  `;

  execFileSync(process.execPath, ['-e', program], {
    cwd: path.resolve(__dirname, '..'),
    env: { ...process.env, NODE_ENV: 'production' }
  });
});

test('the selector parser preserves CSS Modules escapes for class and id values', () => {
  const selectorParser = require('postcss-selector-parser');
  const escaped = String.raw`file\+selected`;
  const id = selectorParser.id({ value: 'old' });
  id.value = escaped;

  expect(selectorParser.className({ value: escaped }).toString()).toBe(`.${escaped}`);
  expect(id.toString()).toBe(`#${escaped}`);
});
