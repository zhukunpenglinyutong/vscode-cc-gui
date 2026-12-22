import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { loadHost } from './test/load-host.mjs';

function host() {
  const fixture = bridgeFixture(process.cwd());
  const { bridge, webview, messages } = fixture;
  let replays = 0;
  bridge._permissionIpc.replayPendingDialogs = () => { replays++; };
  bridge._dispatcher = bridge._createDispatcher();
  function send(epoch, payload, requestId) {
    return bridge.handleWebviewMessage({ type: 'bridge', epoch, payload, requestId }, webview);
  }
  return { ...fixture, send, replayCount: () => replays,
    open: async epoch => {
      await bridge.handleWebviewMessage({ type: 'page_open', epoch }, webview);
      await send(epoch, 'frontend_ready');
      messages.splice(0);
    },
  };
}

test('page ready is idempotent, runtime ready is independent, stale and unknown commands cannot run', async () => {
  const { bridge, open, send, messages, replayCount, writes } = host();
  await open(1);
  await send(1, 'frontend_ready');
  assert.equal(replayCount(), 1);
  bridge._handleDaemonLine({ type: 'daemon', event: 'ready' });
  assert.equal(messages.filter(m => m.name === 'onSdkLoaded').length, 1);
  await open(2);
  await send(1, 'send_message:{"text":"old"}');
  await send(undefined, 'send_message:{"text":"legacy"}');
  await send(2, 'no_such_handler:α:b\n值', '1');
  assert.equal(writes.length, 0);
  assert.equal(replayCount(), 2);
  assert.ok(messages.some(m => m.type === 'bridge_result' && m.requestId === '1' && !m.success && m.code === 'unsupported'));
});

test('an async reply from a previous page is dropped, A failures stay on the issuing page', async () => {
  const { bridge, open, send, messages } = host();
  await open(1);
  let resume;
  bridge._fileUndo.undo = () => new Promise(resolve => { resume = resolve; });
  const undo = send(1, 'undo_file_changes:{"requestId":"u","provider":"claude","sessionId":"s"}');
  await open(2);
  resume({ success: false });
  await undo;
  assert.equal(messages.length, 0);
  for (const [event, type] of [['undo_file_changes', 'undo_file_result'], ['delete_sessions', 'delete_history_sessions_result'], ['switch_provider', 'provider_write_result']]) {
    await send(2, event + ':{"requestId":"a"}');
    assert.ok(messages.some(m => m.type === type && m.epoch === 2 && !JSON.parse(m.content).success), type);
  }
});

test('only binding-matched title and history signals advance the panel', async () => {
  const { bridge, webview, open, send, messages, writes } = host();
  await open(1);
  await send(1, 'send_message:{"text":"hello"}');
  const id = writes[0].id;
  bridge._handleDaemonLine({ id, line: '[SESSION_ID] mine' });
  const binding = bridge._sessions.get(webview);
  await send(1, 'sync_completion_title:{"sessionId":"other","title":"wrong"}');
  assert.equal(binding.title, undefined);
  await send(1, 'sync_completion_title:{"sessionId":"mine","title":"title"}');
  assert.equal(binding.title, 'title');
  await send(1, 'history_render_complete:{"sessionId":"mine"}');
  assert.notEqual(binding.history, 'rendered');
  await send(1, 'history_dom_committed:{"sessionId":"mine"}');
  await send(1, 'history_render_complete:{"sessionId":"mine"}');
  assert.equal(binding.history, 'rendered');
  await send(1, 'update_history_title:{"sessionId":"mine","title":"manual"}');
  await send(1, 'sync_completion_title:{"sessionId":"mine","title":"late"}');
  bridge._handleDaemonLine({ type: 'daemon', event: 'title_generated', id, sessionId: 'mine', title: 'late' });
  assert.equal(binding.title, 'manual');
  assert.ok(!messages.some(m => m.name === 'updateSessionTitle'));
});

test('installed panel bootstrap preserves raw arguments, queues initialization and correlates timeouts', async () => {
  const { CcGuiPanel } = loadHost('src/panel.ts', { Uri: { joinPath() {} } }, {
    fs: {
      existsSync: file => file.endsWith('/index.html') || existsSync(file),
      readFileSync: (file, encoding) => file.endsWith('/index.html') ? '<html><head></head></html>' : readFileSync(file, encoding),
    },
  });
  const { bridge, webview } = bridgeFixture('');
  bridge.getLanguageConfig = () => ({});
  const panel = new CcGuiPanel({ extensionPath: process.cwd() }, bridge);
  webview.asWebviewUri = () => 'vscode://test';
  const html = panel._getHtml(webview);
  const script = [...html.matchAll(/<script nonce="[^"]+">([\s\S]*?)<\/script>/g)].find(m => m[1].includes('acquireVsCodeApi'))?.[1];
  const sent = [], calls = [], listeners = {};
  let state, timeout;
  const window = { addEventListener: (event, listener) => { listeners[event] = listener; },
    updateMessages: (...args) => calls.push(args), onSdkLoaded: (...args) => calls.push(args),
    alert: () => assert.fail('arbitrary callbacks forbidden') };
  const api = { getState: () => state, setState: value => { state = value; }, postMessage: m => sent.push(m) };
  runInNewContext(script, { window, acquireVsCodeApi: () => api,
    setTimeout: cb => { timeout = cb; }, clearTimeout: () => {} });
  const epoch = sent[0]?.epoch;
  assert.equal(sent[0]?.type, 'page_open');
  window.sendToJava('get_mode');
  assert.equal(sent.length, 1);
  window.sendToJava('frontend_ready');
  assert.deepEqual(sent.slice(1).map(m => m.payload), ['frontend_ready', 'get_mode']);
  const message = data => listeners.message({ data: { epoch, ...data } });
  message({ type: 'callback', name: 'updateMessages', args: ['文:字\n', null, 2] });
  message({ type: 'callback', name: 'onSdkLoaded', args: [] });
  message({ type: 'callback', name: 'alert', args: [] });
  message({ type: 'callback', epoch: 0, name: 'onSdkLoaded', args: [] });
  assert.deepEqual(calls, [['文:字\n', null, 2], []]);
  const modes = [];
  window.onModeReceived = (...args) => modes.push(args);
  message({ type: 'mode_received', provider: 'codex', content: 'plan' });
  message({ type: 'mode_received', epoch: 0, provider: 'claude', content: 'bypassPermissions' });
  assert.deepEqual(modes, [['plan', 'codex']]);
  const pending = window.__ccguiRequest('send_message:一:二\n三');
  assert.equal(sent.at(-1).payload, 'send_message:一:二\n三');
  message({ type: 'bridge_result', requestId: sent.at(-1).requestId, success: true });
  assert.equal(await pending, true);
  const refused = window.__ccguiRequestResult('send_message:continue');
  const requestId = sent.at(-1).requestId;
  message({ type: 'bridge_result', requestId: '123456', success: false, code: 'codex_archived' });
  message({ type: 'bridge_result', requestId, success: false, code: 'codex_other_writer' });
  message({ type: 'bridge_result', requestId, success: true });
  const result = await refused;
  assert.equal(result.success, false);
  assert.equal(result.code, 'codex_other_writer');
  const change = window.__ccguiRequest('create_new_session:{}');
  message({ type: 'bridge_result', requestId: sent.at(-1).requestId, success: true, nextRevision: 4 });
  assert.equal(await change, true);
  window.sendToJava('set_model:next');
  assert.equal(sent.at(-1).revision, 4);
  message({ type: 'usage_data', content: '{}' });
  assert.equal(window.__preMountStreamBuffer, undefined);
  const late = window.__ccguiRequest('send_message:late');
  timeout();
  assert.equal(await late, false);
});

function mountedPanels() {
  const { bridge } = host();
  function surface() {
    const messages = [];
    let receive, dispose, visibility;
    const subscription = { dispose() {} };
    const view = {
      visible: true,
      messages,
      webview: {
        postMessage(message) { messages.push(message); },
        onDidReceiveMessage(listener) { receive = listener; return subscription; },
      },
      onDidDispose(listener) { dispose = listener; return subscription; },
      onDidChangeVisibility(listener) { visibility = listener; return subscription; },
      onDidChangeViewState() { return subscription; },
      receive: message => receive(message),
      show(visible) { view.visible = visible; visibility(); },
      close() {
        // VS Code marks the panel disposed before invoking onDidDispose.
        Object.defineProperty(view, 'webview', { get() { throw new Error('Webview is disposed'); } });
        dispose();
      },
      ready(epoch = 1) {
        receive({ type: 'page_open', epoch });
        receive({ type: 'bridge', epoch, payload: 'frontend_ready' });
      },
      inserts: () => messages.filter(message => message.name === 'insertCodeSnippetAtCursor'),
    };
    return view;
  }
  const main = surface(), secondary = surface(), editor = surface();
  let answer;
  const { CcGuiPanel } = loadHost('src/panel.ts', {
    Uri: { joinPath() {} }, ViewColumn: { Active: 1 },
    window: {
      createWebviewPanel(_type, title) { editor.title = title; return editor; },
      showInputBox: () => new Promise(resolve => { answer = resolve; }),
    },
  });
  const panel = new CcGuiPanel({ extensionPath: process.cwd() }, bridge);
  panel._getHtml = () => '';
  bridge.pushLanguageConfig = () => {};
  panel.resolveWebviewView(main);
  panel.resolveWebviewView(secondary);
  main.ready();
  secondary.ready();
  panel.openChatTab();
  editor.ready();
  return { panel, main, secondary, editor, bridge, answer: text => answer(text) };
}

test('the active command target skips hidden sidebars after editor disposal and ignores stale focus', async () => {
  const { main, secondary, editor, bridge } = mountedPanels();
  const binding = bridge._sessions.get(main.webview);
  main.show(false);
  await bridge.insertIntoChat('editor');
  assert.equal(editor.inserts().length, 1);
  editor.close();
  main.receive({ type: 'focus', epoch: 0 });
  await bridge.insertIntoChat('secondary');
  assert.equal(secondary.inserts().length, 1);
  assert.equal(main.inserts().length, 0);
  main.show(true);
  assert.equal(bridge._sessions.get(main.webview), binding);
  await bridge.insertIntoChat('main');
  assert.equal(main.inserts().length, 1);
  main.close();
  await bridge.insertIntoChat('back to secondary');
  assert.equal(secondary.inserts().length, 2);
  assert.equal(bridge.capturePage(binding.webview), undefined);
});

test('a delayed editor title prompt cannot rename a replacement session', async () => {
  const { panel, editor, bridge, answer } = mountedPanels();
  const original = editor.title;
  const rename = panel.renameActiveChatTab();
  await bridge.handleWebviewMessage({ type: 'bridge', payload: 'create_new_session:', epoch: 1 }, editor.webview);
  answer('retired');
  await rename;
  assert.equal(editor.title, original);
  assert.equal(bridge._sessions.get(editor.webview).titleSource, undefined);
});

test('commands received before ready never cross a workspace change', async () => {
  const { bridge, editor } = mountedPanels();
  editor.receive({ type: 'page_open', epoch: 2 });
  await bridge.insertIntoChat('prior');
  bridge._changeWorkspace(process.cwd() + '/new');
  editor.receive({ type: 'bridge', epoch: 2, payload: 'frontend_ready:' });
  assert.equal(editor.inserts().length, 0);
  assert.ok(editor.messages.some(m => m.type === 'workspace_changed'));
});

test('a generated title during reload survives the first question fallback and cannot replace a manual title', async () => {
  const { bridge, webview, open, send, messages, writes } = host();
  await open(1);
  await send(1, 'send_message:{"text":"question"}');
  const { id } = writes[0];
  bridge._handleDaemonLine({ id, line: '[SESSION_ID] mine' });
  bridge._handleDaemonLine({ id, done: true, success: true });
  await bridge.handleWebviewMessage({ type: 'page_open', epoch: 2 }, webview);
  const title = { type: 'daemon', event: 'title_generated', id, sessionId: 'mine', title: 'generated' };
  bridge._handleDaemonLine(title);
  const updates = () => messages.filter(m => m.name === 'updateSessionTitle');
  assert.equal(updates().length, 0);
  await send(2, 'frontend_ready');
  await send(2, 'frontend_ready');
  bridge._handleDaemonLine(title);
  await send(2, 'sync_completion_title:{"sessionId":"mine","title":"question"}');
  assert.deepEqual(updates().map(m => [m.epoch, ...m.args]), [[2, 'mine', 'generated']]);
  assert.equal(bridge._sessions.get(webview).title, 'generated');
  await send(2, 'sync_completion_title:{"sessionId":"mine","title":"generated"}', '1');
  assert.equal(messages.find(m => m.type === 'bridge_result' && m.requestId === '1')?.success, true);
  await send(2, 'update_history_title:{"sessionId":"mine","title":"manual"}');
  await bridge.handleWebviewMessage({ type: 'page_open', epoch: 3 }, webview);
  await send(3, 'frontend_ready');
  assert.equal(bridge._sessions.get(webview).title, 'manual');
  assert.equal(updates().length, 1);
});
