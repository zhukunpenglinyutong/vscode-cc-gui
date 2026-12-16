import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadHost } from './test/load-host.mjs';

test('VS Code loads ESM and CSS from the local resource root after the host identity seed', () => {
  const index = '<html><head><script type="module" src="./assets/index.js"></script>'
    + '<link rel="stylesheet" href="./assets/style.css"></head><body><div id="app"></div></body></html>';
  const { CcGuiPanel } = loadHost('src/panel.ts', { Uri: { joinPath() {} } }, {
    fs: { existsSync: () => true, readFileSync: () => index },
  });
  const bridge = { onCreateTab() {}, registerWebview: () => 'panel-id', getLanguageConfig: () => ({ language: '</script>' }) };
  const html = new CcGuiPanel({ extensionPath: '.' }, bridge)._getHtml({
    asWebviewUri: () => 'https://local/resource', cspSource: 'https://local',
  });
  assert.match(html, /type="module" src="https:\/\/local\/resource\/assets\/index.js"/);
  assert.match(html, /href="https:\/\/local\/resource\/assets\/style.css"/);
  assert.match(html, /worker-src blob:/);
  assert.doesNotMatch(html, /script-src[^;]*'unsafe-inline'|cc-gui-webview\.local/);
  const nonce = html.match(/script-src 'nonce-([^']+)'/)?.[1];
  assert.ok(nonce && html.includes('<script nonce="' + nonce + '">'));
  for (const key of ['__INITIAL_TAB_PROVIDER__', '__CCGUI_PAGE_CONTEXT_READY__', '__CCGUI_DRAFT_CACHE_KEY__', '__pendingLanguageConfig']) {
    assert.ok(html.indexOf(key) >= 0 && html.indexOf(key) < html.indexOf('type="module"'), key);
  }
  assert.doesNotMatch(html, /"language":"<\/script>/);
});
