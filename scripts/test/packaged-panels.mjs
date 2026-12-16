// Smoke test of the actual installed entry points. VS Code's registration,
// panel and URI APIs are mocked. No desktop or browser is started.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activatePreview, waitFor } from './runtime-c-host.mjs';

function makePanel() {
  const messages = [];
  let receive, close;
  const subscribe = () => ({ dispose() {} });
  const raw = {
    cspSource: 'https://test-resource.invalid',
    asWebviewUri: uri => 'https://test-resource.invalid' + uri.fsPath,
    postMessage: message => messages.push(message),
    onDidReceiveMessage(handler) { receive = handler; return subscribe(); },
  };
  return {
    messages, visible: true, webview: raw, onDidChangeVisibility: subscribe, onDidChangeViewState: subscribe,
    onDidDispose(handler) { close = handler; return subscribe(); },
    send: message => receive(message), close: () => close(),
  };
}

test('packaged sidebar providers and editor tab seed distinct real HTML, accept three turns and dispose independently', async t => {
  const { bridge, vscode, children, commands, providers } = activatePreview(t, process.argv[2]);
  vscode.workspace.isTrusted = true;
  const [left, right, editor] = [makePanel(), makePanel(), makePanel()];
  vscode.window.createWebviewPanel = (name, title, column, options) => {
    assert.equal(name, 'ccGui.chatTab');
    editor.webview.options = options;
    return editor;
  };
  providers.get('ccGui.mainView').resolveWebviewView(left);
  providers.get('ccGui.secondaryView').resolveWebviewView(right);
  commands.get('ccGui.newSession')();
  const pages = [left, right, editor];
  const ids = new Set();
  for (const panel of pages) {
    const { html, options } = panel.webview;
    assert.equal(options.enableScripts, true);
    assert.equal(options.localResourceRoots.length, 2);
    assert.match(html, /worker-src blob:/);
    assert.match(html, /type="module".*https:\/\/test-resource\.invalid.*webview\/dist\/assets\/index.js/);
    assert.ok(html.indexOf('acquireVsCodeApi()') < html.indexOf('type="module"'));
    const binding = bridge._sessions.get(panel.webview);
    assert.ok(html.includes(JSON.stringify(binding.panelId)));
    ids.add(binding.panelId);
    panel.send({ type: 'page_open', epoch: 1 });
    panel.send({ type: 'bridge', payload: 'frontend_ready:', epoch: 1, revision: 1 });
  }
  assert.equal(ids.size, 3);
  assert.equal(children.length, 0);
  for (const [index, panel] of pages.entries()) {
    const text = 'quick-' + index;
    panel.send({ type: 'bridge', requestId: '1', revision: 1, epoch: 1, payload: 'send_message:' + JSON.stringify({ text }) });
  }
  await waitFor('three isolated turns', () => pages.every(page => page.messages.some(m => m.name === 'onStreamEnd')));
  assert.equal(children.length, 3);
  for (const [index, panel] of pages.entries()) {
    const rows = JSON.parse(panel.messages.findLast(msg => msg.name === 'updateMessages').args[0]);
    assert.deepEqual(rows.filter(row => row.type === 'user').map(row => row.content), ['quick-' + index]);
    assert.match(rows.at(-1).content, /离线回复/);
    panel.close();
    assert.equal(bridge._sessions.get(panel.webview), undefined);
    assert.equal(bridge._daemons.pids().size, 2 - index);
  }
});
