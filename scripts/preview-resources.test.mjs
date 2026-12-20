import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { loadHost } from './test/load-host.mjs';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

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

function editorHost(t, version = '1.106.0') {
  const { bridge, vscode, commands, providers } = activatePreview(t);
  const tabs = [], focused = [];
  const subscribe = () => ({ dispose() {} });
  vscode.version = version;
  vscode.commands.executeCommand = command => focused.push(command);
  vscode.window.createWebviewPanel = (viewType, title, placement) => {
    const tab = {
      viewType, title, placement,
      webview: {
        asWebviewUri: () => 'https://test.invalid', cspSource: 'https://test.invalid',
        postMessage() {}, onDidReceiveMessage: subscribe,
      },
      onDidChangeViewState: subscribe, onDidDispose: callback => { tab.close = callback; return subscribe(); },
    };
    tabs.push(tab);
    return tab;
  };
  return { bridge, vscode, commands, providers, tabs, focused, openBeside: commands.get(titleCommand) };
}

test('new tabs from the secondary sidebar share an adjacent group and release it on close', async t => {
  const { bridge, vscode, providers, tabs } = editorHost(t);
  vscode.ViewColumn.Beside = -2;
  const page = openPage(bridge, {provider:'codex'});
  const webview = page.binding().webview;
  const subscribe = () => ({dispose() {}});
  Object.assign(webview, { asWebviewUri:() => 'https://test.invalid', cspSource:'https://test.invalid',
    onDidReceiveMessage:subscribe });
  const viewType = 'ccGui.secondaryView';
  providers.get(viewType).resolveWebviewView({ viewType, webview, visible:true,
    onDidChangeVisibility:subscribe, onDidDispose:subscribe });
  await page.reload();
  assert.ok(await page.send('create_new_tab'));
  assert.equal(tabs[0].placement.viewColumn, vscode.ViewColumn.Beside);
  assert.equal(bridge._sessions.get(tabs[0].webview).provider, 'codex');
  tabs[0].viewColumn = 3;
  await page.send('create_new_tab');
  assert.equal(tabs[1].placement.viewColumn, 3);
  tabs[1].viewColumn = 3;
  tabs[0].close();
  await page.send('create_new_tab');
  assert.equal(tabs[2].placement.viewColumn, 3);
  tabs[1].close();
  tabs[2].close();
  await page.send('create_new_tab');
  assert.equal(tabs[3].placement.viewColumn, vscode.ViewColumn.Beside);
});

test('the editor title focuses the secondary sidebar without opening another editor tab', async t => {
  const { bridge, vscode, commands, tabs, focused, openBeside } = editorHost(t);
  const secondary = manifest.contributes.views['cc-gui-secondary'].find(view => view.type === 'webview');
  await openBeside();
  assert.equal(tabs.length, 0);
  commands.get('ccGui.newSession')();
  const [center] = tabs;
  const original = bridge._sessions.get(center.webview);
  assert.equal(center.placement.viewColumn, vscode.ViewColumn.Active);
  await openBeside();
  assert.deepEqual(focused, [secondary.id + '.focus', secondary.id + '.focus']);
  assert.equal(tabs.length, 1);
  assert.equal(bridge._sessions.get(center.webview), original);
  await commands.get('ccGui.openPanel')();
  assert.equal(focused.at(-1), 'ccGui.mainView.focus');
});

test('the title uses the primary sidebar on hosts without secondary sidebar contributions', async t => {
  const { tabs, focused, openBeside } = editorHost(t, '1.105.1');
  await openBeside();
  assert.deepEqual(focused, ['ccGui.mainView.focus']);
  assert.equal(tabs.length, 0);
});

test('a failed sidebar focus preserves the current chat and allows retry without splitting', async t => {
  const { bridge, vscode, commands, tabs, focused, openBeside } = editorHost(t, '1.151.0-insider');
  commands.get('ccGui.newSession')();
  const original = bridge._sessions.get(tabs[0].webview);
  t.mock.method(vscode.commands, 'executeCommand', async () => { throw new Error('Focus failed'); }, { times: 1 });
  await assert.rejects(async () => openBeside(), /side bar/i);
  assert.equal(bridge._sessions.get(tabs[0].webview), original);
  assert.deepEqual(focused, []);
  await openBeside();
  assert.deepEqual(focused, ['ccGui.secondaryView.focus']);
  assert.equal(tabs.length, 1);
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
