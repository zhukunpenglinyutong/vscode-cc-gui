import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { loadHost } from './test/load-host.mjs';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { activatePreview } from './test/runtime-c-host.mjs';

const titleCommand = manifest.contributes.menus['editor/title'].find(item => item.group === 'navigation@100').command;

test('the editor opens CC GUI with a color icon independent of the sidebar masks', () => {
  const { commands, viewsContainers } = manifest.contributes;
  const open = commands.find(item => item.command === titleCommand);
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

function editorHost(t) {
  const { bridge, vscode, commands } = activatePreview(t);
  const tabs = [], focused = [], reveals = [];
  const subscribe = () => ({ dispose() {} });
  vscode.ViewColumn = { Active: -1, Beside: -2, One: 1, Two: 2 };
  vscode.commands.executeCommand = command => focused.push(command);
  vscode.window.createWebviewPanel = (viewType, title, placement) => {
    let close;
    const tab = {
      viewType, title, placement, viewColumn: tabs.length ? vscode.ViewColumn.Two : vscode.ViewColumn.One,
      webview: {
        asWebviewUri: () => 'https://test.invalid', cspSource: 'https://test.invalid',
        postMessage() {}, onDidReceiveMessage: subscribe,
      },
      onDidChangeViewState: subscribe,
      onDidDispose(listener) { close = listener; return subscribe(); },
      dispose: () => close(),
      reveal: (column, preserveFocus) => reveals.push([tab.title, column, preserveFocus]),
    };
    tabs.push(tab);
    return tab;
  };
  return { bridge, vscode, commands, tabs, focused, reveals, openBeside: commands.get(titleCommand) };
}

test('the editor title opens and reuses a side chat independently of the current tab and sidebar', async t => {
  const { bridge, vscode, commands, tabs, focused, reveals, openBeside } = editorHost(t);
  commands.get('ccGui.newSession')();
  const [center] = tabs;
  const original = bridge._sessions.get(center.webview);
  assert.equal(center.placement.viewColumn, vscode.ViewColumn.Active);
  await openBeside();
  assert.equal(tabs.length, 2);
  const side = tabs[1];
  assert.equal(side.viewType, 'ccGui.chatTab');
  assert.deepEqual(side.placement, { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false });
  const session = bridge._sessions.get(side.webview);
  assert.notEqual(session.panelId, original.panelId);
  await openBeside();
  assert.equal(tabs.length, 2);
  assert.deepEqual(reveals, [[side.title, side.viewColumn, false]]);
  assert.equal(bridge._sessions.get(side.webview), session);
  assert.deepEqual(focused, []);

  side.dispose();
  assert.equal(bridge._sessions.get(side.webview), undefined);
  await openBeside();
  assert.equal(tabs[2].placement.viewColumn, vscode.ViewColumn.Beside);
  assert.equal(bridge._sessions.get(center.webview), original);
  await commands.get('ccGui.openPanel')();
  assert.deepEqual(focused, ['ccGui.mainView.focus']);
});

test('a failed side split keeps the current session and allows another click', async t => {
  const { bridge, vscode, commands, tabs, focused, openBeside } = editorHost(t);
  commands.get('ccGui.newSession')();
  const original = bridge._sessions.get(tabs[0].webview);
  t.mock.method(vscode.window, 'createWebviewPanel', () => { throw new Error('Split failed'); }, { times: 1 });
  await assert.rejects(async () => openBeside(), /Split failed/);
  assert.equal(bridge._sessions.get(tabs[0].webview), original);
  assert.deepEqual(focused, []);
  await openBeside();
  assert.equal(tabs[1].placement.viewColumn, vscode.ViewColumn.Beside);
});

test('after joining editor groups the icon moves the same chat back to the side', async t => {
  const { vscode, commands, tabs, reveals, openBeside } = editorHost(t);
  commands.get('ccGui.newSession')();
  await openBeside();
  const side = tabs[1];
  side.viewColumn = vscode.ViewColumn.One;
  await openBeside();
  assert.deepEqual(reveals, [[side.title, vscode.ViewColumn.Beside, false]]);
  assert.equal(tabs.length, 2);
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
