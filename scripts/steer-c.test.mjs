import test from 'node:test';
import assert from 'node:assert/strict';
import { readyChat, openPage } from './test/stream-c.mjs';

async function turn(t) {
  const { bridge, binding, writes, messages, send: dispatch } = await readyChat(t);
  await dispatch('send_message', { text: 'hello' });
  const id = writes.at(-1).id;
  const send = (event, data, turnId = id) => dispatch(event, data, turnId);
  const line = line => bridge._handleDaemonLine({ id, line });
  line('[SESSION_ID] native');
  line('[STREAM_START]');
  line('[CONTENT_DELTA] "first"');
  const answer = (result, key = writes.at(-1).id, owner = binding) =>
    bridge._claudeStream.packet(owner, { id: key, done: true, success: true, result });
  const receipt = (status, data = {}) => bridge._claudeStream.packet(binding, {
    type: 'daemon', event: 'steer_result', id: '',
    details: { sessionId: 'native', runtimeSessionEpoch: binding.panelId + '-' + binding.generation,
      steerId: 'attempt', steerUuid: 'uuid', status, ...data },
  });
  const callbacks = name => messages.filter(m => m.name === name).map(m => JSON.parse(m.args[0]));
  const receipts = () => callbacks('onSteerReceipt');
  const rows = () => callbacks('updateMessages').at(-1);
  const steer = (extra, request) => send('steer_message', { text: 'add', steerId: 'attempt', ...extra }, request);
  const finish = () => bridge._handleDaemonLine({ id, done: true, success: true });
  await send('steerCapabilitiesRequest');
  return { bridge, binding, answer, receipt, receipts, send, steer, line, writes, callbacks, finish, rows };
}

test('the live daemon probe gates steering, each attempt claims one foreground turn and one CLI uuid', async t => {
  const f = await turn(t);
  assert.equal(f.writes.at(-1).method, 'claude.getCapabilities');
  f.answer({ steer: true });
  assert.deepEqual(f.callbacks('onSteerCapabilities').at(-1), { sessionId: 'native', steer: true });
  await f.steer({ attachments: [{ data: 'YQ==', fileName: 'a', mediaType: 'image/png' }] });
  const packet = f.writes.at(-1);
  assert.equal(packet.method, 'claude.steer');
  assert.equal(packet.params.message, 'add');
  assert.equal(packet.params.sessionId, 'native');
  assert.equal(packet.params.runtimeSessionEpoch, f.binding.panelId + '-1');
  f.answer({ accepted: true, steerId: 'attempt', steerUuid: 'uuid' });
  await f.steer();
  assert.equal(f.writes.at(-1), packet);
  f.receipt('folded', { sessionId: 'other' });
  f.receipt('folded', { steerUuid: 'wrong' });
  assert.deepEqual(f.receipts().map(r => r.status), ['accepted']);
  f.receipt('folded', { rowUuid: 'cli' });
  f.receipt('undelivered');
  f.line('[CONTENT_DELTA] "last"');
  f.finish();
  assert.deepEqual(f.receipts().map(r => r.status), ['accepted', 'folded']);
  f.bridge._handleFrontendReady(f.binding.page.view);
  const bubble = f.rows().find(r => r.raw.steerId === 'attempt');
  assert.ok(bubble.steered);
  assert.equal(bubble.steerBoundary.text, 'first');
  assert.equal(bubble.raw.message.content[0].source.data, 'YQ==');
  assert.equal(f.rows().find(r => r.type === 'assistant').content, 'firstlast');
});

test('old CLI, stale turn, oversized payload and a changed session cannot inject', async t => {
  const f = await turn(t);
  f.answer({ steer: false });
  await f.steer();
  assert.equal(f.receipts().at(-1).reason, 'unsupported_cli_version');
  await f.send('steerCapabilitiesRequest');
  f.answer({ steer: true });
  await f.steer({ steerId: 'a' }, 'old');
  await f.steer({ steerId: 'b', sessionId: 'other' });
  await f.steer({ steerId: 'c', runtimeSessionEpoch: 'wrong' });
  await f.steer({ steerId: 'd', text: 'a'.repeat(200001) });
  await f.steer({ steerId: 'e', attachments: Array(11).fill({}) });
  assert.equal(f.writes.some(packet => packet.method === 'claude.steer'), false);
  assert.equal(f.receipts().filter(r => r.status === 'rejected').length, 6);
});

test('rejection restores input through the authoritative receipt and never sends a second command', async t => {
  const f = await turn(t);
  f.answer({ steer: true });
  await f.steer();
  f.answer({ accepted: false, steerId: 'attempt', reason: 'no_active_turn' });
  f.finish();
  assert.equal(f.receipts().at(-1).status, 'rejected');
  assert.equal(f.rows().some(row => row.raw.steerId), false);
  assert.equal(f.writes.filter(p => p.method === 'claude.steer').length, 1);
});

test('unconfirmed delivery is preserved on reload, then upgraded only by a matching deferred receipt', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const f = await turn(t);
  f.answer({ steer: true });
  await f.steer();
  t.mock.timers.tick(61000);
  f.finish();
  f.bridge._handleFrontendReady(f.binding.page.view);
  assert.equal(f.rows().at(-1).steerUnconfirmed, true);
  f.receipt('undelivered', { reason: 'deferred_to_next_turn' });
  assert.equal(f.rows().at(-1).steerDeferred, true);
  assert.equal(f.rows().at(-1).steered, false);
  assert.equal(f.writes.filter(p => p.method === 'claude.steer').length, 1);
});

test('obsolete probe after a newer turn or page replacement cannot enable insertion', async t => {
  const f = await turn(t);
  const probe = f.writes.at(-1).id;
  f.finish();
  await f.send('send_message', { text: 'new' });
  f.answer({ steer: true }, probe);
  await f.steer();
  assert.ok(!f.callbacks('onSteerCapabilities').some(r => r.steer));
  assert.ok(!f.writes.some(p => p.method === 'claude.steer'));
});

test('an acknowledged injection cannot be retracted by a duplicate done or inherit an unrelated handoff id', async t => {
  const f = await turn(t);
  f.answer({ steer: true });
  await f.steer({ clientMessageId: 'another-prompt' });
  f.answer({ accepted: true, steerId: 'attempt', steerUuid: 'uuid' });
  f.answer({ accepted: false, steerId: 'attempt', reason: 'no_active_turn' });
  f.receipt('folded');
  assert.deepEqual(f.receipts().map(r => r.status), ['accepted', 'folded']);
  assert.equal(f.rows().at(-1).raw.clientMessageId, undefined);
});

test('a background page uses only its own probe and folded receipt while the active editor continues', async t => {
  const f = await turn(t);
  const editorMessages = [];
  const editor = { postMessage(message) { editorMessages.push(message); } };
  f.bridge.registerWebview(editor);
  t.after(() => f.bridge.unregisterWebview(editor));
  f.bridge._webview = editor;
  const send = await openPage(f.bridge, editor);
  const binding = f.bridge._sessions.get(editor);
  const sidebarProbe = f.writes.at(-1);
  await send('send_message', { text: 'hello', model: 'second' });
  const request = f.writes.at(-1);
  f.bridge._handleDaemonLine({ id: request.id, line: '[SESSION_ID] editor' });
  await send('steerCapabilitiesRequest', undefined, request.id);
  const editorProbe = f.writes.at(-1);
  f.answer({ steer: true }, sidebarProbe.id, binding);
  f.answer({ steer: false }, editorProbe.id, binding);
  assert.deepEqual(f.callbacks('onSteerCapabilities'), []);
  f.answer({ steer: true }, sidebarProbe.id);
  await f.steer();
  const sidebarSteer = f.writes.at(-1);
  await send('steer_message', { text: 'other', steerId: 'attempt' }, request.id);
  assert.equal(f.writes.at(-1), sidebarSteer);
  const editorReplies = () => editorMessages.filter(m => m.name === 'onSteerReceipt').map(m => JSON.parse(m.args[0]));
  assert.deepEqual(editorReplies().map(r => r.status), ['rejected']);
  assert.deepEqual(f.receipts(), []);
  f.receipt('folded', { sessionId: 'editor', runtimeSessionEpoch: editorProbe.params.runtimeSessionEpoch });
  assert.deepEqual(f.receipts(), []);
  f.receipt('folded');
  f.finish();
  assert.equal(f.rows().filter(row => row.steered).length, 1);
  assert.deepEqual(editorReplies().map(r => r.status), ['rejected']);
  assert.equal(f.bridge._sessions.request(request.id)?.phase, 'running');
  f.bridge._handleDaemonLine({ id: request.id, done: true, success: true });
});
