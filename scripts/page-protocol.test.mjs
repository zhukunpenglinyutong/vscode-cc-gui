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
  bridge._permissionIpc = { start() {}, replayPendingDialogs() { replays++; } };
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
  const script = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].find(m => m[1].includes('acquireVsCodeApi'))?.[1];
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
  const pending = window.__ccguiRequest('send_message:一:二\n三');
  assert.equal(sent.at(-1).payload, 'send_message:一:二\n三');
  message({ type: 'bridge_result', requestId: sent.at(-1).requestId, success: true });
  assert.equal(await pending, true);
  const change = window.__ccguiRequest('create_new_session:{}');
  message({ type: 'bridge_result', requestId: sent.at(-1).requestId, success: true, nextRevision: 4 });
  assert.equal(await change, true);
  window.sendToJava('set_model:next');
  assert.equal(sent.at(-1).revision, 4);
  const late = window.__ccguiRequest('send_message:late');
  timeout();
  assert.equal(await late, false);
});
