import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bridgeFixture } from './test/bridge-fixture.mjs';

function start() {
  const fixture = bridgeFixture(process.cwd());
  const { bridge, webview, messages } = fixture;
  bridge._dispatcher = bridge._createDispatcher();
  let epoch = 0, seq = 0;
  const send = (event, data = {}) => bridge.handleWebviewMessage({
    type: 'bridge', epoch, payload: event + ':' + JSON.stringify(data), requestId: String(++seq),
  }, webview);
  const reload = async () => {
    await bridge.handleWebviewMessage({ type: 'page_open', epoch: ++epoch }, webview);
    await bridge.handleWebviewMessage({ type: 'bridge', epoch, payload: 'frontend_ready:' }, webview);
  };
  const line = (id, line) => bridge._handleDaemonLine({ id, line });
  const result = () => messages.filter(m => m.type === 'bridge_result').at(-1);
  return { ...fixture, send, reload, line, result };
}

test('reject invalid inputs, hidden provider substitution and missing history before interrupting the live turn', async () => {
  const { reload, send, line, writes, messages, result } = start();
  await reload();
  await send('send_message', { text: 'real' });
  const id = writes[0].id;
  line(id, '[SESSION_ID] old');
  for (const [event, data] of [
    ['send_message', { text: 'again' }],
    ['send_message_with_attachments', { text: 'broken', attachments: [null] }],
    ['create_new_session', { provider: 'unknown', transitionToken: 'one' }],
    ['load_session', { provider: 'pi', sessionId: 'old', transitionToken: 'two' }],
    ['load_session', { provider: 'claude', sessionId: 'missing', transitionToken: 'three' }],
  ]) {
    await send(event, data);
    assert.equal(result()?.success, false, event);
  }
  assert.equal(writes.length, 1);
  line(id, '[CONTENT_DELTA] "kept"');
  assert.ok(messages.some(m => m.content === 'kept'));
});

test('send is acknowledged before output, end is final once, late error and stop cannot end a retry', async () => {
  const { bridge, reload, send, line, writes, messages, result } = start();
  await reload();
  await send('send_message', { text: 'one:二\nthree' });
  const first = writes[0].id;
  assert.equal(writes[0].params.text, 'one:二\nthree');
  assert.equal(result()?.success, true);
  line(first, '[CONTENT_DELTA] "first"');
  line(first, '[STREAM_END]');
  line(first, '[CONTENT_DELTA] "obsolete"');
  bridge._handleDaemonLine({ id: first, done: true, success: true });
  await send('send_message', { text: 'two' });
  const second = writes.at(-1).id;
  line(second, '[CONTENT_DELTA] "second"');
  line(first, '[SEND_ERROR] old');
  bridge._handleDaemonLine({ id: first, done: true, success: false });
  assert.equal(messages.filter(m => m.type === 'stream_end').length, 1);
  assert.ok(!messages.some(m => m.type === 'send_error' || m.content === 'obsolete'));
  await send('interrupt_session', { targetRequestIds: [first] });
  assert.deepEqual(writes.at(-1).params.targetRequestIds, [second]);
  line(second, '[CONTENT_DELTA] "after-stop"');
  bridge._handleDaemonLine({ id: second, done: true, success: false, cancelled: true });
  assert.equal(messages.filter(m => m.type === 'stream_end').length, 2);
  assert.ok(!messages.some(m => m.type === 'send_error' || m.content === 'after-stop'));
});

test('transition success precedes new binding delivery, stale native ids cannot resume the old thread', async () => {
  const { reload, send, line, messages, writes, result } = start();
  await reload();
  await send('send_message', { text: 'one' });
  const first = writes[0].id;
  line(first, '[SESSION_ID] old');
  messages.length = 0;
  await send('create_new_session', { transitionToken: 'next', provider: 'codex' });
  assert.equal(messages[0].type, 'bridge_result');
  assert.equal(messages[0].success, true);
  assert.ok(messages.some(m => m.type === 'session_id' && m.content === ''));
  await send('send_message', { text: 'two', sessionId: 'old', provider: 'codex' });
  assert.equal(result()?.success, false);
  await send('send_message', { text: 'two', provider: 'codex' });
  assert.equal(writes.at(-1).method, 'codex.send');
  line(first, '[CONTENT_DELTA] "stale"');
  assert.ok(!messages.some(m => m.content === 'stale'));
});

test('reload replays stream content once per JS realm, never resends a message or records usage again', async () => {
  const { reload, send, line, writes, messages } = start();
  await reload();
  await send('send_message', { text: 'same' });
  const id = writes[0].id;
  line(id, '[CONTENT_DELTA] "一"');
  line(id, '[THINKING_DELTA] "二"');
  for (let epoch = 2; epoch <= 3; epoch++) {
    await reload();
    const replay = messages.filter(m => m.epoch === epoch && /^(stream_start|content_delta|thinking_delta)$/.test(m.type));
    assert.deepEqual(replay.map(m => m.content), [undefined, '一', '二']);
  }
  assert.equal(writes.length, 1);
});

test('stop before acceptance settles the pending send, a delayed stop cannot cancel a newer turn', async () => {
  const { bridge, send, reload, writes, result, messages, webview } = start();
  await reload();
  bridge._daemons.write = (owner, packet) => { writes.push(packet); return true; };
  const pending = send('send_message', { text: 'hello' });
  const old = writes.at(-1).id;
  assert.equal(result(), undefined);
  await send('interrupt_session');
  await pending;
  assert.equal(messages.find(m => m.requestId === '1')?.success, false);
  assert.equal(messages.find(m => m.requestId === '1')?.code, 'send_cancelled');
  bridge._handleDaemonLine({ type: 'accepted', id: old });
  bridge._handleDaemonLine({ id: old, done: true, cancelled: true, success: false });
  const retry = send('send_message', { text: 'retry' });
  const id = writes.at(-1).id;
  bridge._handleDaemonLine({ type: 'accepted', id });
  await retry;
  const prior = writes.length;
  await bridge.handleWebviewMessage({ type: 'bridge', payload: 'abort:', epoch: 1, turnId: old }, webview);
  assert.equal(writes.length, prior);
  assert.equal(bridge._sessions.request(id).phase, 'running');
});

test('rejected or stale history never commits, accepted history sends callback only after the receipt', async () => {
  const { bridge, send, reload, messages } = start();
  await reload();
  let complete;
  bridge._historyService.readSession = () => new Promise(resolve => { complete = resolve; });
  const late = send('load_session', { sessionId: 'old', transitionToken: 'one' });
  await send('create_new_session', { transitionToken: 'two' });
  complete([{ type: 'user', content: 'old' }]);
  await late;
  assert.ok(!messages.some(m => m.type === 'session_messages'));
  bridge._historyService.readSession = () => [{ type: 'user', content: 'new' }];
  await send('load_session', { sessionId: 'new', transitionToken: 'three' });
  const receipt = messages.findIndex(m => m.type === 'bridge_result' && m.requestId === '3');
  assert.ok(receipt >= 0 && receipt < messages.findIndex(m => m.type === 'session_messages'));
});

test('control replies and malformed deltas do not start, end or fail a chat, errors deduplicate per turn', async () => {
  const { bridge, reload, send, line, messages, writes } = start();
  await reload();
  await send('send_message', { text: 'one' });
  const chat = writes.at(-1).id;
  await send('preconnect');
  const control = writes.at(-1).id;
  line(control, '[CONTENT_DELTA] "control"');
  bridge._handleDaemonLine({ id: control, done: true, success: false });
  assert.doesNotThrow(() => line(chat, '[THINKING_DELTA] malformed'));
  line(chat, '[CONTENT_DELTA] {}');
  assert.ok(!messages.some(m => ['stream_start', 'stream_end', 'send_error'].includes(m.type)));
  for (const id of [chat, 'retry']) {
    if (id === 'retry') await send('send_message', { text: 'two' });
    const turn = id === chat ? chat : writes.at(-1).id;
    for (let i = 0; i < 2; i++) line(turn, '[SEND_ERROR] Connection timed out');
    bridge._handleDaemonLine({ id: turn, done: true, success: false });
  }
  assert.equal(messages.filter(m => m.type === 'send_error').length, 2);
  assert.equal(messages.filter(m => m.type === 'stream_end').length, 2);
});

test('workspace change invalidates UI state, buffered turns and pending history without waiting for IO', async () => {
  const { bridge, reload, send, messages, webview } = start();
  await reload();
  bridge._historyService.readSession = () => new Promise(() => {});
  const pending = send('load_session', { sessionId: 'old' });
  bridge._changeWorkspace(process.cwd() + '/Q');
  assert.ok(messages.some(m => m.type === 'workspace_changed'));
  await pending;
  assert.equal(bridge._sessions.get(webview).sessionId, '');
});

test('restoring the first provider preserves its queued model, a later transition returns the next revision', async () => {
  const { bridge, reload, messages, webview } = start();
  await reload();
  const send = (payload, requestId) => bridge.handleWebviewMessage({ type: 'bridge', epoch: 1, revision: 1, payload, requestId }, webview);
  await send('set_provider:codex');
  await send('set_model:custom');
  assert.equal(bridge._sessions.get(webview).model, 'custom');
  await send('create_new_session:{"provider":"claude"}', '1');
  const revision = messages.filter(m => m.type === 'binding_changed').at(-1).revision;
  assert.equal(messages.find(m => m.type === 'bridge_result' && m.requestId === '1').nextRevision, revision);
  await send('set_model:stale');
  assert.equal(bridge._sessions.get(webview).model, '');
});
