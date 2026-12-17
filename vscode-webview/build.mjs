import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { readFileSync, writeFileSync } from 'node:fs';
import { changelog } from './extract-changelog.mjs';

const root = fileURLToPath(new URL('../webview/', import.meta.url));
const require = createRequire(root + 'package.json');
const { version, repository } = require('../package.json');
const source = 'export const APP_VERSION = ' + JSON.stringify(version + ' · VS Code Preview') + ';\n';
const generated = root + 'src/version/version.ts';
try {
  if (readFileSync(generated, 'utf8') !== source) writeFileSync(generated, source);
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  writeFileSync(generated, source, { flag: 'wx' });
}

if (!process.argv.includes('--prepare')) {
  // Inherit React/SWC and chunking from the pinned config, bypass the Gradle lifecycle.
  const { build } = require('vite');
  await build({
    root,
    base: './',
    // Settings adapters outside webview/ must use the same React and translation contexts.
    resolve: { dedupe: ['react', 'react-dom', 'react-i18next'] },
    // Upstream debugging calls include the current prompt and file names.
    esbuild: { pure: ['console.debug', 'console.log', 'console.info'] },
    plugins: [{
      name: 'ccgui-vscode',
      enforce: 'pre',
      transformIndexHtml: {
        order: 'pre',
        handler: () => '<!doctype html><html><head><meta charset="UTF-8">'
          + '<meta name="viewport" content="width=device-width, initial-scale=1">'
          + '<title>CC GUI · Claude Preview</title></head><body><div id="app"></div>'
          + '<script type="module" src="/src/main.tsx"></script></body></html>',
      },
      load(id) {
        if (id.endsWith('/src/version/changelog.ts')) return 'export const CHANGELOG_DATA = ' + JSON.stringify(changelog);
      },
      transform(code, id) {
        if (id.endsWith('/src/utils/bridge.ts')) {
          return code.replace('https://github.com/zhukunpenglinyutong/jetbrains-cc-gui', repository.url);
        }
        if (id.endsWith('/src/contexts/draftStorage.ts')) {
          return code.replace("'https://cc-gui-webview.local/drafts/'", "new URL('/drafts/', location.origin).href");
        }
      },
    }],
    build: {
      target: 'chrome114',
      rollupOptions: { output: {
        entryFileNames: 'assets/[name].js',
        assetFileNames: asset => asset.names.includes('index.css') ? 'assets/style.css' : 'assets/[name]-[hash][extname]',
      } },
    },
  });
}
