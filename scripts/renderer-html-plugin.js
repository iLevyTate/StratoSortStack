const fs = require('node:fs');
const path = require('node:path');

// The splash script and style are CSP-hashed. Keep the template intact in both
// build modes and only inject the initial assets, in webpack's dependency order.
class RendererHtmlPlugin {
  static render(template, files) {
    const html = template.replace(/\r\n/g, '\n');
    const tags = [];
    for (const file of files) {
      if (!/\.(css|js)$/.test(file)) continue;
      if (!/^[\w.@~-]+$/.test(file)) throw new Error(`Invalid renderer asset: ${file}`);
      tags.push(
        file.endsWith('.css')
          ? `<link rel="stylesheet" href="./${file}">`
          : `<script defer src="./${file}"></script>`
      );
    }
    if (!files.includes('renderer.js') || !html.includes('</head>')) {
      throw new Error('Missing renderer entry or closing head tag');
    }
    return html.replace('</head>', () => tags.join('\n    ') + '\n  </head>');
  }

  apply(compiler) {
    const name = 'RendererHtmlPlugin';
    const template = path.resolve(compiler.context, 'src/renderer/index.html');
    const { Compilation, sources } = compiler.webpack;
    compiler.hooks.thisCompilation.tap(name, (compilation) => {
      compilation.fileDependencies.add(template);
      compilation.hooks.processAssets.tap(
        { name, stage: Compilation.PROCESS_ASSETS_STAGE_SUMMARIZE },
        () => {
          const files = compilation.entrypoints.get('renderer').getFiles();
          const page = RendererHtmlPlugin.render(fs.readFileSync(template, 'utf8'), files);
          compilation.emitAsset('index.html', new sources.RawSource(page));
        }
      );
    });
  }
}

module.exports = RendererHtmlPlugin;
