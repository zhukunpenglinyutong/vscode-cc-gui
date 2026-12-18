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

test('editor serializer and sidebar resolve independent scoped bookmarks from VS Code state', async t => {
  const { bridge, vscode, providers, serializers } = activatePreview(t, process.argv[2]);
  vscode.workspace.isTrusted = true;
  const saved = new Map();
  bridge.context.workspaceState = { get: key => saved.get(key), update: async (key,value) => saved.set(key,value) };
  const start = panel => {
    panel.send({ type:'page_open', epoch:1 });
    panel.send({ type:'bridge', payload:'frontend_ready:', epoch:1, revision:1 });
  };
  const sidebar = providers.get('ccGui.mainView');
  const source = makePanel();
  sidebar.resolveWebviewView(source);
  start(source);
  const ccguiPanel = bridge._sessions.get(source.webview).panelId;
  const target = { provider:'claude', sessionId:'demo-target', transitionToken:'resume' };
  source.send({type:'bridge',requestId:'1',epoch:1,revision:1,payload:'load_session:'+JSON.stringify(target)});
  await waitFor('persisted bookmark',()=>saved.get('ccg.resume.'+ccguiPanel)?.id===target.sessionId);
  source.close();

  const editor=makePanel(), wrong=makePanel(), restored=makePanel();
  const state = {ccguiPanel,sessionId:'demo-reference',provider:'codex'};
  await serializers.get('ccGui.chatTab').deserializeWebviewPanel(editor,state);
  sidebar.resolveWebviewView(wrong,{state:{...state,ccguiPanel:'not-a-bookmark'}});
  sidebar.resolveWebviewView(restored,{state});
  for (const panel of [editor,wrong,restored]) start(panel);
  await waitFor('both surfaces',()=>[editor,restored].every(p=>p.messages.some(m=>m.type==='history_window')));
  for (const panel of [editor,restored]) {
    assert.equal(panel.messages.find(m=>m.type==='history_window').info.sessionId,target.sessionId);
    assert.match(panel.messages.findLast(m=>m.name==='updateMessages').args[0],/P target/);
    assert.equal(bridge._sessions.get(panel.webview).provider,'claude');
  }
  assert.equal(bridge._sessions.get(wrong.webview).sessionId,'');
  assert.ok(!wrong.messages.some(m=>m.type==='history_window'));
  for (const panel of [editor,wrong,restored]) panel.close();
});
