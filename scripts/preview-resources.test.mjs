import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { loadHost } from './test/load-host.mjs';
import { bridgeFixture } from './test/bridge-fixture.mjs';

test('the editor opens CC GUI with a color icon independent of the sidebar masks', () => {
  const { commands, menus, viewsContainers } = manifest.contributes;
  const open = commands.find(item => item.command === 'ccGui.openPanel');
  assert.ok(menus['editor/title'].some(item => item.command === open.command));
  const activity = viewsContainers.activitybar.find(item => item.id === 'cc-gui-activity');
  const secondary = viewsContainers.secondarySidebar.find(item => item.id === 'cc-gui-secondary');
  const svg = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
  assert.match(svg(activity.icon), /currentColor/);
  for (const file of new Set(typeof open.icon === 'string' ? [open.icon] : [open.icon.light, open.icon.dark])) {
    assert.notEqual(file, activity.icon);
    assert.notEqual(file, secondary.icon);
    assert.ok(new Set(svg(file).match(/fill="#[0-9a-f]{6}"/gi)).size >= 2, 'expected color facets');
  }
});

function previewPanel() {
  const index = '<html><head><script type="module" src="./assets/index.js"></script>'
    + '<link rel="stylesheet" href="./assets/style.css"></head><body><div id="app"></div></body></html>';
  const { CcGuiPanel } = loadHost('src/panel.ts', { Uri: { joinPath() {} } }, {
    fs: { existsSync: () => true, readFileSync: () => index },
  });
  const { bridge, webview, state } = bridgeFixture('/project');
  bridge.getLanguageConfig = () => ({ language: '</script>' });
  bridge.supportsUltracode = () => false;
  const tab = {
    asWebviewUri: () => 'https://local/resource', cspSource: 'https://local',
  };
  const panel = new CcGuiPanel({ extensionPath: '.' }, bridge);
  return { tab, panel, bridge, webview, state };
}

test('the HTML uses the new tab binding even if the source switches provider before mount', () => {
  const { tab, panel, bridge, webview, state } = previewPanel();
  state.set('ccg.permission_mode', 'bypassPermissions');
  state.set('ccg.reasoning_effort', 'max');
  bridge._switch(bridge._sessions.get(webview), 'kimi');
  bridge.registerWebview(tab, undefined, undefined, webview);
  bridge._switch(bridge._sessions.get(webview), 'claude');
  assert.match(panel._getHtml(tab), /window\.__INITIAL_TAB_PROVIDER__ = "kimi"/);
  assert.equal(bridge._sessions.get(tab).mode, 'default');
  assert.equal(bridge._sessions.get(tab).effort, '');
});

test('VS Code loads ESM and CSS from the local resource root after the host identity seed', () => {
  const { tab, panel } = previewPanel();
  const html = panel._getHtml(tab);
  assert.match(html, /type="module" src="https:\/\/local\/resource\/assets\/index.js"/);
  assert.match(html, /href="https:\/\/local\/resource\/assets\/style.css"/);
  assert.match(html, /worker-src blob:/);
  assert.match(html, /window\.__INITIAL_TAB_PROVIDER__ = "claude"/);
  assert.doesNotMatch(html, /script-src[^;]*'unsafe-inline'|cc-gui-webview\.local/);
  const nonce = html.match(/script-src 'nonce-([^']+)'/)?.[1];
  assert.ok(nonce && html.includes('<script nonce="' + nonce + '">'));
  for (const key of ['__INITIAL_TAB_PROVIDER__', '__CCGUI_PAGE_CONTEXT_READY__', '__CCGUI_DRAFT_CACHE_KEY__', '__pendingLanguageConfig']) {
    assert.ok(html.indexOf(key) >= 0 && html.indexOf(key) < html.indexOf('type="module"'), key);
  }
  assert.doesNotMatch(html, /"language":"<\/script>/);
});
