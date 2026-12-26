import { loadHost } from './test/load-host.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readyChat } from './test/stream-c.mjs';

async function page(t) {
  const host = await readyChat(t);
  const { bridge, binding, messages, send } = host;
  bridge.context.storageUri = { fsPath: join(binding.cwd, 'storage') };
  const queue = async (action, fields = {}) => {
    const requestId = randomUUID();
    await send('queue_recovery', { provider: binding.provider, sessionId: binding.sessionId || null, action, requestId, ...fields });
    const reply = messages.find(m => m.type === 'queue-recovery-response' && m.detail.requestId === requestId);
    assert.ok(reply, action);
    return reply.detail;
  };
  return { ...host, queue };
}

test('a backup belongs to one chat, retains chips and attachments, and excludes uncertain sends from bulk restore', async t => {
  const { binding, queue, bridge } = await page(t);
  binding.sessionId = 'native-a';
  const { owner } = await queue('bind');
  const data = 'aGk=';
  const file = { id:'img', fileName:'image.png', mediaType:'image/png' };
  const { blobHash } = await queue('putAttachment', { owner, attachment: { ...file, data } });
  assert.ok(blobHash);
  const items = [
    { id:'one', queuedAt:1, content:'first' },
    { id:'two', queuedAt:2, content:'@/p/a', draftContent:'@a',
      draftFileSpans:[{ displayPath:'a', absolutePath:'/p/a', offset:0 }], attachments:[{ ...file, blobHash }] },
  ];
  assert.equal((await queue('write', { owner, revision:1, items })).ok, true);
  assert.equal((await queue('markDispatch', { owner, revision:2, itemId:'one' })).ok, true);
  assert.equal((await queue('write', { owner, revision:1, items:[] })).ok, false);
  assert.equal((await queue('write', { owner, revision:3, items:[], sessionId:'wrong' })).ok, false);
  bridge._queues.release(binding);
  binding.sessionId = 'native-b';
  assert.deepEqual((await queue('bind')).candidates, []);
  binding.sessionId = 'native-a';
  const next = await queue('bind');
  assert.equal(next.candidates[0].items[0].dispatching, true);
  const restored = await queue('restore', { owner:next.owner, sourceOwners:[owner], revision:1, items:[], requestedIds:['one','two'] });
  assert.deepEqual(restored.items.map(row => row.id), ['two']);
  assert.deepEqual(restored.items[0].draftFileSpans, items[1].draftFileSpans);
  assert.deepEqual(restored.items[0].attachments, [{ ...file, data }]);
  assert.equal(restored.candidates[0].items[0].id, 'one');
  assert.equal((await queue('discard', { owner, revision:4, sourceOwners:[next.owner] })).ok, false);
  const retried = await queue('retryItem', { owner:next.owner, revision:2, items:[items[1]], sourceOwners:[owner], itemId:'one' });
  assert.deepEqual(retried.items.map(row => row.id), ['two','one']);
  assert.deepEqual(retried.candidates, []);
});

test('Claude side questions never enter the chat and only the originating page can cancel or receive them', async t => {
  const { binding, send, writes, messages, bridge } = await page(t);
  binding.effort = 'high';
  await send('get_session_suppliers', { provider:'claude', requestId:'catalog' });
  const menu = JSON.parse(messages.findLast(m => m.name === 'onSessionSuppliers').args[0]);
  const ask = { question:'why', requestId:'ask1', history:[], model:'sonnet', sessionId:null,
    runtimeSessionEpoch:menu.runtimeSessionEpoch, supplierId:menu.activeSupplierId || null, reasoningEffort:'disabled' };
  await send('ask_side_question', { ...ask, requestId:'invalid', sessionId:'not-this-session' });
  assert.equal(writes.length, 0);
  await send('ask_side_question', ask);
  const packet = writes.at(-1);
  assert.equal(packet?.method, 'claude.askSideQuestion');
  assert.equal(packet.params.reasoningEffort, undefined);
  assert.equal(packet.params.runtimeSessionEpoch, binding.panelId + '-' + binding.generation);
  assert.equal(bridge._sessions.ids(binding).length, 0);
  const finish = id => bridge._sideQuestions.packet(binding, { id, done:true, success:true, result:{response:'because'} });
  finish('wrong');
  const answers = () => messages.filter(m => m.name === 'onSideQuestionResult').map(m => JSON.parse(m.args[0]));
  assert.equal(answers()[0].code, 'side_question_stale');
  finish(packet.id);
  finish(packet.id);
  assert.equal(answers().length, 2);
  assert.equal(answers()[1].response, 'because');
  await send('ask_side_question', { ...ask, requestId:'ask2' });
  const second = writes.at(-1);
  await send('cancel_side_question', { requestId:'ask2' });
  assert.equal(writes.at(-1).method, 'claude.cancelSideQuestion');
  assert.equal(writes.at(-1).params.sideQuestionId, second.params.sideQuestionId);
  finish(second.id);
  assert.equal(answers().length, 2);
  assert.equal(messages.some(m => m.name === 'updateMessages'), false);
});

test('compaction splits replies exactly once and a delayed pre-compaction snapshot stays with its segment', async t => {
  const { bridge, messages, send, writes } = await page(t);
  await send('send_message', { text:'question' });
  const id = writes.at(-1).id;
  const emit = data => bridge._handleDaemonLine({ id, line:'[MESSAGE] ' + JSON.stringify(data) });
  const first = { type:'assistant', uuid:'before', message:{ id:'m1', content:[{ type:'text', text:'Before' }] } };
  emit(first);
  const cut = { type:'system', subtype:'compact_boundary', uuid:'cut' };
  emit(cut);
  emit(cut);
  bridge._handleDaemonLine({ id, line:'[CONTENT_DELTA] "After"' });
  emit(first);
  bridge._handleDaemonLine({ id, done:true, success:true });
  const rows = JSON.parse(messages.findLast(m => m.name === 'updateMessages').args[0]);
  assert.deepEqual(rows.map(r => r.content), ['question','Before','','After']);
  assert.equal(messages.filter(m => m.name === 'onCompactionBoundary').length, 1);
});

test('Codex buffers early usage for its own turn, preserves it through replacement and drops late frames', () => {
  const { CodexTranscript } = loadHost('src/bridge/services/CodexTranscript.ts');
  const output = [];
  const transcript = new CodexTranscript({page:{view:{postMessage:m => output.push(m)}}}, () => 42);
  const line = (packet, id='op') => transcript.line('[MESSAGE] ' + JSON.stringify(packet), 'thread', 'turn', id);
  const assistant = text => ({ type:'assistant', codexItemId:'a', message:{ content:[{ type:'text', text }] } });
  const rows = () => JSON.parse(output.findLast(m => m.name === 'updateMessages').args[0]);
  line({type:'result', usage:{input_tokens:50,output_tokens:8},session_id:'thread'});
  line({type:'event_msg',payload:{type:'token_count', info:{ last_token_usage:{input_tokens:19}, model_context_window:1000 }}});
  transcript.start('op');
  line(assistant('a'));
  line(assistant('abc'));
  line({type:'result',usage:{input_tokens:1000},session_id:'sibling'});
  transcript.finish();
  assert.equal(rows()[0].raw.turnUsage.input_tokens, 50);
  assert.equal(rows()[0].raw.usage.input_tokens, 19);
  assert.equal(rows()[0].raw.usage.model_context_window, 1000);
  line({type:'result',usage:{input_tokens:1000},session_id:'thread'});
  transcript.start('next');
  line(assistant('b'), 'next');
  transcript.finish();
  assert.equal(rows()[1].raw.turnUsage, undefined);
});

test('Gemini live context survives a late usage step without increasing billable totals', async t => {
  const { bridge, binding, messages } = await page(t);
  const { CliStream } = loadHost('src/bridge/services/CliStream.ts');
  const stream = bridge._claudeStream;
  const owner = { ...binding, provider:'gemini' };
  stream.prepare(owner, 'turn', { text:'ask' });
  stream.accept(owner, 'turn');
  const cli = new CliStream('turn', true, packet => {
    if (packet.line) stream.line(owner, 'turn', packet.line);
  }, 'gemini');
  for (const line of ['[MESSAGE_START]', '[CONTEXT_USAGE] {"used":45,"size":200}', '[CONTENT_DELTA] "answer"',
    '[CONTEXT_USAGE] {"used":0,"size":200}', '[USAGE] {"input_tokens":12,"output_tokens":2,"contextSnapshot":false}',
    '[STREAM_END]']) cli.read(line);
  cli.done(true);
  stream.finish(owner,'turn');
  stream.restore(owner);
  const rows = JSON.parse(messages.findLast(m => m.name === 'updateMessages').args[0]);
  assert.deepEqual(rows.at(-1).raw.usage, {input_tokens:45,model_context_window:200});
  assert.equal(rows.at(-1).raw.turnUsage.input_tokens,12);
  assert.equal(rows.at(-1).raw.message.usage,undefined);
});

test('a missing attachment cannot consume a backup or replace the destination queue', async t => {
  const { binding, queue, bridge } = await page(t);
  binding.sessionId = 'native-lost';
  const { owner } = await queue('bind');
  const file = { id:'img', fileName:'a.png', mediaType:'image/png' };
  const { blobHash } = await queue('putAttachment', { owner, attachment:{ ...file, data:'aGk=' } });
  const items = [{ id:'old', queuedAt:1, content:'old', attachments:[{ ...file, blobHash }] }];
  assert.equal((await queue('write', { owner, revision:1, items })).ok, true);
  bridge._queues.release(binding);
  const next = await queue('bind');
  const live = [{ id:'live', queuedAt:2, content:'unsent' }];
  assert.equal((await queue('write', { owner:next.owner, revision:1, items:live })).ok, true);
  const { readdirSync, readFileSync, unlinkSync } = await import('node:fs');
  const root = join(binding.cwd, 'storage', 'queue-recovery');
  const dir = join(root, readdirSync(root)[0]);
  const manifest = join(dir, 'queue.json');
  const before = readFileSync(manifest);
  unlinkSync(join(dir, blobHash));
  const failed = await queue('restore', { owner:next.owner, revision:2, items:live, sourceOwners:[owner], requestedIds:['old'] });
  assert.equal(failed.ok, false);
  assert.deepEqual(readFileSync(manifest), before);
  const current = await queue('list', { owner:next.owner });
  assert.deepEqual(current.items.map(item => item.id), ['live']);
  assert.equal(current.candidates[0].items[0].error, 'QUEUE_INVALID_ATTACHMENT');
});

test('a replacement page can recover the last commit after losing page state without creating a second copy', async t => {
  const { bridge, binding, webview, messages, queue } = await page(t);
  binding.sessionId = 'native-reload';
  const { owner } = await queue('bind');
  const items = [{ id:'ready', content:'waiting', queuedAt:1 }, { id:'sent', content:'uncertain', queuedAt:2 }];
  assert.equal((await queue('write', { owner, revision:1, items })).ok, true);
  await bridge.handleWebviewMessage({ type:'page_open', epoch:2 }, webview);
  await bridge.handleWebviewMessage({ type:'bridge', epoch:2, payload:'frontend_ready:' }, webview);
  const request = async (action, fields = {}) => {
    const requestId = randomUUID();
    const data = { provider:binding.provider, sessionId:binding.sessionId, action, requestId, ...fields };
    await bridge.handleWebviewMessage({ type:'bridge', epoch:2, revision:2, payload:'queue_recovery:' + JSON.stringify(data) }, webview);
    const reply = messages.find(m => m.type === 'queue-recovery-response' && m.detail.requestId === requestId);
    assert.equal(reply?.epoch, 2);
    return reply.detail;
  };
  const next = await request('bind');
  assert.notEqual(next.owner, owner);
  assert.equal(next.candidates[0].items.length, 2);
  assert.equal((await request('write', { owner, revision:2, items:[] })).ok, false);
  const marked = await request('markDispatch', { owner:next.owner, revision:1, itemId:'sent' });
  assert.equal(marked.candidates[0].items[1].dispatching, true);
  const write = await request('write', { owner:next.owner, revision:2, items:items.slice(0,1) });
  assert.deepEqual(write.candidates[0].items.map(item => item.id), ['sent']);
  const current = await request('list', { owner:next.owner });
  assert.deepEqual(current.items.map(item => item.id), ['ready']);
  assert.equal(current.candidates[0].items[0].dispatching, true);
});

for (const provider of ['codex', 'claude']) test(provider + ' cold backup keeps an in-flight steer separate from unsent rows', async t => {
  const { isQueueRow } = loadHost('vscode-webview/queueRecovery.ts');
  const { binding, queue, bridge } = await page(t);
  binding.provider = provider;
  binding.sessionId = 'native-session';
  const { owner } = await queue('bind');
  const items = [
    { id:'a', content:'insert', queuedAt:1, status:'steering', dispatching:true, steerId:'attempt',
      steerAttemptId:'attempt', steerSession:binding.sessionId },
    { id:'b', content:'unsent', queuedAt:2 },
  ];
  assert.ok((await queue('write', { owner, revision:1, items })).ok);
  bridge._queues.release(binding);
  const next = await queue('bind');
  const saved = next.candidates[0].items;
  assert.ok(saved.every(isQueueRow), 'Webview must accept the complete backup');
  assert.equal(saved[0].status, 'steered-unconfirmed');
  assert.equal(saved[0].dispatching, true);
  const restored = await queue('restore', { owner:next.owner, revision:1, items:[], sourceOwners:[owner], requestedIds:['a','b'] });
  assert.deepEqual(restored.items.map(item => item.content), ['unsent']);
  assert.deepEqual(restored.candidates[0].items, [saved[0]]);
});

test('legacy disk rows without steer IDs require review and malformed status is still rejected', () => {
  const { queueRows } = loadHost('src/bridge/services/queueRows.ts');
  const { isQueueRow } = loadHost('vscode-webview/queueRecovery.ts');
  const legacy = { id:'old', content:'insert', queuedAt:1, status:'steering', dispatching:true };
  assert.equal(isQueueRow(legacy), false);
  for (const status of ['steering','steered']) {
    const [row] = queueRows([{ ...legacy, status }]);
    assert.equal(isQueueRow(row), true);
    assert.equal(row.dispatching, true);
    assert.equal(row.status, 'steered-unconfirmed');
  }
  assert.throws(() => queueRows([{ ...legacy, status:'unknown' }]), /INVALID_REQUEST/);
});

test('Codex backup keeps references and skills, and a retry clears only its own delivery state', async t => {
  const { binding, queue, bridge } = await page(t);
  binding.provider = 'codex';
  binding.sessionId = 'native-codex';
  const { owner } = await queue('bind');
  const row = { id:'queued', content:'$review @one', queuedAt:3, status:'steered-unconfirmed',
    fileTags:[{ displayPath:'one', absolutePath:'/p/one' }], skills:[{ name:'review', path:'/p/review/SKILL.md' }] };
  assert.ok((await queue('write', { owner, revision:1, items:[row] })).ok);
  assert.equal((await queue('write', { owner, revision:2, items:[{ ...row, skills:[null] }] })).ok, false);
  bridge._queues.release(binding);
  const next = await queue('bind');
  const saved = next.candidates[0].items[0];
  assert.equal(saved.dispatching, true);
  assert.equal(saved.status, row.status);
  const retried = await queue('retryItem', { owner:next.owner, revision:1, items:[], sourceOwners:[owner], itemId:row.id });
  assert.equal(retried.items[0].status, undefined);
  assert.deepEqual(retried.items[0].fileTags, row.fileTags);
  assert.deepEqual(retried.items[0].skills, row.skills);
});
