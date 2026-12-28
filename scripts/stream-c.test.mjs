import test from 'node:test';
import assert from 'node:assert/strict';
import { readyChat } from './test/stream-c.mjs';
import {
  createTurnState, prepareMessageOutput, processMessageContent, processStreamEvent, shouldOutputMessage,
} from '../ai-bridge/services/claude/stream-event-processor.js';

async function preview(t) {
  const { bridge, webview, writes, messages, state, binding, send } = await readyChat(t);
  const line = (id, value) => bridge._handleDaemonLine({ id, line: typeof value === 'string'
    ? value : '[MESSAGE] ' + JSON.stringify(value) });
  const finish = (id, success = true) => bridge._handleDaemonLine({ id, done: true, success });
  const callback = name => messages.filter(m => m.name === name).map(m => m.args);
  const rows = () => JSON.parse(callback('updateMessages').at(-1)[0]);
  const emit = (event, extra = {}, owner = binding) => bridge._claudeStream.packet(owner, {
    type: 'daemon', event, id: '', details: {
      sessionId: owner.sessionId, runtimeSessionEpoch: owner.panelId + '-' + owner.generation, ...extra,
    },
  });
  return { bridge, binding, webview, writes, messages, state, send, line, finish, callback, rows, process: emit };
}

test('v0.7 snapshot is authoritative for fast replies, reloads, compact, tool receipts and distinct images', async t => {
  const { bridge, binding, writes, messages, send, line, finish, callback, rows } = await preview(t);
  const submit = async (clientMessageId, data) => {
    await send('send_message_with_attachments', { clientMessageId, text: 'same',
      attachments: [{ fileName: 'a.png', mediaType: 'image/png', data }] });
    return writes.at(-1).id;
  };
  const id = await submit('first', 'YQ==');
  line(id, '[SESSION_ID] s');
  line(id, '[STREAM_START]');
  line(id, '[THINKING_DELTA] "think"');
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "one"');
  const tool = { type: 'tool_use', id: 'call', name: 'Read', input: { file_path: 'a' } };
  const assistant = { type: 'assistant', message: { content: [{ type: 'text', text: 'one' }, tool] } };
  line(id, assistant);
  line(id, assistant);
  line(id, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'call', content: 'ok' }] } });
  line(id, { type: 'user', isCompactSummary: true, message: { content: 'summary' } });
  bridge._handleFrontendReady(binding.page.view);
  const replay = callback('onStreamStart').at(-1);
  assert.equal(replay[0], 'replay');
  assert.equal(replay[3], id);
  assert.equal(JSON.parse(replay[1]).thinking, '');
  assert.equal(rows()[1].raw.message.content[0].thinking, 'think');
  assert.equal(replay[2], callback('updateMessages').at(-1)[1]);
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "two"');
  line(id, { type: 'result', result: 'two', duration_ms: 207, usage: { output_tokens: 3 } });
  finish(id);
  finish(id);
  line(id, '[CONTENT_DELTA] "late"');
  assert.equal(callback('onStreamEnd').length, 1);
  const [before, answer] = rows().filter(row => row.type === 'assistant');
  assert.equal(before.content, 'one');
  assert.equal(answer.content, 'two');
  assert.equal(answer.durationMs, 207);
  assert.equal(answer.raw.turnUsage.output_tokens, 3);
  assert.deepEqual(before.raw.message.content.map(b => b.type), ['thinking', 'text', 'tool_use']);
  assert.deepEqual(answer.raw.message.content.map(b => b.type), ['text']);
  assert.equal(rows().filter(r => r.content === '[tool_result]').length, 1);
  assert.equal(rows().filter(r => r.raw?.isCompactSummary).length, 1);
  const second = await submit('next', 'Yg==');
  line(second, { type: 'result', result: 'rapid' });
  finish(second);
  bridge._handleFrontendReady(binding.page.view);
  assert.deepEqual(rows().filter(r => r.content === 'same').map(r => r.raw.message.content[0].source.data), ['YQ==', 'Yg==']);
  assert.equal(rows().at(-1).content, 'rapid');
  assert.deepEqual(callback('onStreamEnd').map(args => args[1]), [id, second]);
  assert.ok(messages.every(m => !['turn_messages', 'message_data', 'stream_end', 'content_delta'].includes(m.type)));
});

test('transitions advance the snapshot barrier and error terminals keep the submitted prompt', async t => {
  const { bridge, binding, messages, callback, writes, send, finish, rows } = await preview(t);
  const history = [{ type: 'user', content: 'history', raw: { uuid: 'u' } }];
  bridge._claudeStream.load(binding, history, 'token');
  assert.deepEqual(messages.filter(m => m.type === 'callback').map(m => m.name),
    ['sessionTransitionStarted', 'clearMessages', 'setSessionId', 'updateMessages', 'historyLoadComplete']);
  assert.deepEqual(callback('historyLoadComplete')[0], [1, 'token']);
  await send('send_message', { text: 'continue' });
  const { id } = writes.at(-1);
  finish(id, false);
  assert.deepEqual(rows().map(r => r.type), ['user', 'user', 'error']);
  assert.equal(rows()[1].content, 'continue');
  assert.equal(callback('onStreamEnd').length, 1);
  assert.ok(callback('updateMessages').at(-1)[1] > callback('clearMessages')[0][0]);
});

test('follow-up activity is epoch-scoped, owns the writer and can be stopped after foreground completion', async t => {
  const { bridge, binding, send, line, writes, process: emit, finish, rows, callback } = await preview(t);
  await send('send_message', { text: 'start' });
  const { id } = writes.at(-1);
  line(id, '[SESSION_ID] origin');
  emit('claude_follow_up_activity', { active: true, runtimeSessionEpoch: 'wrong' });
  assert.equal(binding.followUpId, undefined);
  emit('claude_follow_up_activity', { active: true });
  finish(id);
  const other = bridge._sessions.register({ postMessage() {} }, binding.workspace, binding.cwd, '');
  assert.equal(bridge._sessions.hasWriter(other, 'origin'), true);
  assert.equal(bridge._sessions.busy('claude', 'origin'), true);
  const message = { type: 'assistant', uuid: 'once', message: { id: 'api', content: [{ type: 'text', text: 'note' }] } };
  emit('inter_turn_message', { sessionId: 'unowned', message });
  emit('inter_turn_message', { message: { ...message, session_id: 'unowned' } });
  assert.equal(callback('onInterTurnMessage').length, 0);
  emit('inter_turn_message', { message });
  emit('inter_turn_message', { message });
  assert.equal(callback('onInterTurnMessage').length, 1);
  await send('interrupt_session', undefined, 'wrong');
  assert.equal(writes.length, 1);
  await send('interrupt_session', undefined, binding.followUpId);
  assert.equal(writes.at(-1).method, 'claude.abortTurn');
  assert.equal(writes.at(-1).params.sessionId, 'origin');
  emit('claude_follow_up_activity', { active: false });
  assert.equal(bridge._sessions.hasWriter(other, 'origin'), false);
  bridge._handleFrontendReady(binding.page.view);
  assert.equal(rows().filter(r => r.content === 'note').length, 1);
  emit('title_generated', { title: 'AI' });
  assert.equal(binding.title, 'AI');
  binding.titleSource = 'manual';
  binding.title = 'manual';
  emit('title_generated', { title: 'obsolete' });
  assert.equal(binding.title, 'manual');
});

test('loading follows a pending attachment send through daemon acceptance, rejection and retry', async t => {
  const { bridge, callback, send, finish, messages } = await preview(t);
  let id;
  bridge._daemons.write = (_binding, packet) => { id = packet.id; return true; };
  const submit = () => send('send_message_with_attachments', {
    clientMessageId: 'image', text: 'keep', attachments: [{ fileName: 'a.png', mediaType: 'image/png', data: 'YQ==' }],
  });
  const loading = async () => {
    await send('sync_loading_state');
    return callback('showLoading').at(-1)[0];
  };
  const pending = submit();
  assert.equal(await loading(), true);
  finish(id, false);
  await pending;
  assert.equal(messages.find(m => m.type === 'bridge_result' && m.requestId === '1').success, false);
  assert.equal(await loading(), false);
  assert.equal(callback('updateMessages').length, 0);
  const retry = submit();
  assert.equal(await loading(), true);
  bridge._handleDaemonLine({ id, type: 'accepted' });
  await retry;
  assert.equal(await loading(), true);
  finish(id);
  assert.equal(await loading(), false);
  assert.equal(callback('onStreamEnd').length, 1);
});

test('a send rejected before acceptance releases the reloaded page without committing a prompt', async t => {
  const { webview, bridge, messages, callback } = await preview(t);
  const post = (epoch, type, payload) => bridge.handleWebviewMessage({ epoch, type, payload }, webview);
  let id;
  bridge._daemons.write = (_binding, packet) => { id = packet.id; return true; };
  const pending = bridge.handleWebviewMessage({
    type: 'bridge', epoch: 1, revision: 1, payload: 'send_message:{"text":"preserve"}', requestId: '1',
  }, webview);
  await post(2, 'page_open');
  await post(2, 'bridge', 'frontend_ready:');
  const turns = () => messages.filter(m => m.type === 'turn_changed' && m.epoch === 2);
  assert.equal(turns().at(-1).turnId, id);
  bridge._handleDaemonLine({ id, done: true, success: false });
  await pending;
  assert.equal(turns().at(-1).turnId, undefined);
  assert.deepEqual(callback('showLoading').at(-1), [false]);
  assert.equal(callback('updateMessages').length, 0);
});

test('cumulative snapshots revise their own blocks around tools and preserve intentional repetition', async t => {
  const { writes, send, line, finish, rows } = await preview(t);
  await send('send_message', { text: 'begin' });
  const { id } = writes.at(-1);
  const text = text => ({ type: 'text', text });
  const use = path => ({ type: 'tool_use', id: 'tool', name: 'Read', input: { path } });
  const snapshot = content => line(id, { type: 'assistant', message: { id: 'msg', content } });
  line(id, '[CONTENT_DELTA] "one"');
  snapshot([text('one'), use('a')]);
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "two"');
  snapshot([text('one'), use('b'), text('two!')]);
  line(id, '[CONTENT_DELTA] "!"');
  snapshot([text('one'), use('b'), text('two!')]);
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "two!"');
  finish(id);
  const answer = rows().at(-1);
  assert.deepEqual(answer.raw.message.content, [text('one'), use('b'), text('two!'), text('two!')]);
  assert.equal(answer.content, 'onetwo!two!');
});

test('tool snapshots can join live blocks without repeating or shortening a replayed answer', async t => {
  const { bridge, binding, writes, send, line, finish, rows, callback } = await preview(t);
  await send('send_message', { text: 'inspect' });
  const { id } = writes.at(-1);
  const text = text => ({ type: 'text', text });
  const tool = id => ({ type: 'tool_use', id, name: 'Read', input: { file_path: id } });
  const snapshot = content => line(id, { type: 'assistant', message: { id: 'm', content } });
  const result = tool_use_id => line(id, { type: 'user', message: {
    content: [{ type: 'tool_result', tool_use_id, content: 'ok' }],
  } });
  line(id, '[CONTENT_DELTA] "inspect"');
  snapshot([text('inspect'), tool('a')]);
  result('a');
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "summary:"');
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "done"');
  snapshot([text('inspect'), tool('a'), text('summary:d')]);
  bridge._handleFrontendReady(binding.page.view);
  const baseline = JSON.parse(callback('onStreamStart').at(-1)[1]);
  assert.equal(baseline.content, 'inspectsummary:done');
  snapshot([text('summary:done'), tool('b')]);
  result('b');
  result('b');
  snapshot([text('inspect'), tool('a'), text('summary:done'), tool('b')]);
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "done"');
  line(id, '[CONTENT_DELTA] "done"');
  line(id, { type: 'result', result: 'done' });
  finish(id);
  line(id, '[CONTENT_DELTA] "ignored"');
  bridge._handleFrontendReady(binding.page.view);
  const answer = rows().find(row => row.type === 'assistant');
  assert.equal(answer.content, 'inspectsummary:donedonedone');
  assert.deepEqual(answer.raw.message.content, [
    text('inspect'), tool('a'), text('summary:'), text('done'), tool('b'), text('donedone'),
  ]);
  assert.deepEqual(rows().filter(r => r.content === '[tool_result]').map(r => r.raw.message.content[0].tool_use_id), ['a', 'b']);
});

test('joined tool text fills only the missing suffix, then a new tool can repeat an earlier phrase', async t => {
  const { writes, send, line, finish, rows } = await preview(t);
  await send('send_message', { text: 'inspect' });
  const { id } = writes.at(-1);
  const snapshot = (name, text) => line(id, { type: 'assistant', message: { content: [
    { type: 'text', text }, { type: 'tool_use', id: name, name: 'Read', input: {} },
  ] } });
  line(id, '[CONTENT_DELTA] "first"');
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "second"');
  snapshot('a', 'firstsecond!');
  line(id, '[CONTENT_DELTA] "!"');
  assert.equal(rows()[1].content, 'firstsecond!');
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "next"');
  line(id, '[BLOCK_RESET]');
  line(id, '[CONTENT_DELTA] "word"');
  snapshot('b', 'next');
  finish(id);
  assert.equal(rows()[1].content, 'firstsecond!nextwordnext');
});

function toolStream(t, messages, snapshot) {
  const state = createTurnState({ streamingEnabled: true });
  const output = [];
  const stdout = t.mock.method(process.stdout, 'write', line => { output.push(line.trimEnd()); return true; });
  try {
    const event = event => processStreamEvent({ event }, state);
    for (const blocks of messages) {
      event({ type: 'message_start' });
      for (const [index, text] of blocks.entries()) {
        event({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
        event({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } });
      }
    }
    const content = snapshot.map(text => ({ type: 'text', text }));
    content.push({ type: 'tool_use', id: 'a', name: 'Read', input: {} });
    const assistant = { type: 'assistant', message: { id: 'm', content } };
    assert.ok(prepareMessageOutput(assistant, state));
    assert.ok(shouldOutputMessage(assistant, state));
    output.push(assistant);
    processMessageContent(assistant, state, true);
    return output;
  } finally {
    stdout.mock.restore();
  }
}

for (const { name, messages, snapshot, expected, echo } of [
  { name: 'reused index', messages: [['first'], ['second']], snapshot: ['firstsecond!'],
    expected: ['first', 'second!'], echo: 'firstsecond!' },
  { name: 'partially joined blocks', messages: [['first', 'second', 'third']], snapshot: ['first', 'secondthird'],
    expected: ['first', 'second', 'third'] },
  { name: 'reused index with a shared prefix', messages: [['foo'], ['foo']], snapshot: ['foofoo!'],
    expected: ['foo', 'foo!'], echo: 'foo!' },
  { name: 'intentional repeated words', messages: [['hi'], ['hi']], snapshot: ['hihi'],
    expected: ['hi', 'hi'], echo: 'hi' },
  { name: 'partially joined blocks with a shared prefix', messages: [['foo'], ['bar'], ['foo']],
    snapshot: ['foobar', 'foo!'], expected: ['foo', 'bar', 'foo!'], echo: 'bar' },
  { name: 'missing suffix', messages: [['first']], snapshot: ['first!'], expected: ['first!'], echo: '!' },
]) {
  test('Claude bridge tool snapshot reaches the live transcript once with ' + name, async t => {
    const { writes, send, line, finish, rows, callback } = await preview(t);
    await send('send_message', { text: 'inspect' });
    const { id } = writes.at(-1);
    const frames = toolStream(t, messages, snapshot);
    if (echo) assert.equal(frames.at(-1), '[CONTENT_DELTA] ' + JSON.stringify(echo));
    for (const frame of frames) line(id, frame);
    assert.deepEqual(callback('onContentDelta').map(([value]) => value), messages.flat());
    line(id, '[BLOCK_RESET]');
    line(id, '[CONTENT_DELTA] ' + JSON.stringify(snapshot.at(-1)));
    finish(id);
    assert.deepEqual(rows()[1].raw.message.content.map(block => block.text ?? block.id),
      [...expected, 'a', snapshot.at(-1)]);
    assert.equal(rows()[1].content, expected.join('') + snapshot.at(-1));
  });
}

test('follow-up cancellation waits for its own acknowledgement and cannot stop a subsequent follow-up', async t => {
  const { bridge, binding, send, writes, line, process: emit, finish, messages } = await preview(t);
  await send('send_message', { text: 'start' });
  const { id } = writes.at(-1);
  line(id, '[SESSION_ID] origin');
  finish(id);
  emit('claude_follow_up_activity', { active: true });
  const first = binding.followUpId;
  let acknowledge;
  bridge._daemons.control = () => new Promise(resolve => { acknowledge = resolve; });
  const stop = send('interrupt_session', undefined, first);
  assert.equal(typeof acknowledge, 'function');
  assert.ok(!messages.some(m => m.type === 'bridge_result' && m.requestId === '2'));
  acknowledge(false);
  await stop;
  assert.equal(binding.followUpId, first);
  assert.equal(messages.find(m => m.type === 'bridge_result' && m.requestId === '2').success, false);
  const retry = send('interrupt_session', undefined, first);
  emit('claude_follow_up_activity', { active: false });
  emit('claude_follow_up_activity', { active: true });
  const second = binding.followUpId;
  acknowledge(true);
  await retry;
  assert.notEqual(second, first);
  assert.equal(binding.followUpId, second);
});

test('a confirmed handoff cannot run twice on reload, while manual retry and pre-accept refusal stay independent', async t => {
  const { bridge, send, writes, rows, finish, webview } = await preview(t);
  const prompt = { text: 'same', clientMessageId: 'handoff' };
  const write = bridge._daemons.write;
  bridge._daemons.write = () => false;
  await send('send_message', prompt);
  bridge._daemons.write = write;
  await send('send_message', prompt);
  finish(writes.at(-1).id);
  await bridge.handleWebviewMessage({ type: 'page_open', epoch: 2 }, webview);
  const post = (payload, requestId) => bridge.handleWebviewMessage({
    type: 'bridge', epoch: 2, revision: 2, payload, requestId,
  }, webview);
  await post('frontend_ready:');
  await post('send_message:' + JSON.stringify(prompt), '1');
  assert.equal(writes.length, 1);
  await post('send_message:{"text":"same","clientMessageId":"intentional"}', '2');
  finish(writes.at(-1).id);
  await post('send_message:{"text":"same"}', '3');
  finish(writes.at(-1).id);
  assert.equal(writes.length, 3);
  assert.deepEqual(rows().map(row => row.raw.clientMessageId), ['handoff', 'intentional', undefined]);
});

test('compact metadata survives replay, and background task status never becomes assistant prose', async t => {
  const { bridge, binding, send, writes, line, finish, rows, callback } = await preview(t);
  await send('send_message', { text: '/compact' });
  const { id } = writes.at(-1);
  const boundary = {
    type: 'system', subtype: 'compact_boundary', uuid: 'boundary',
    compact_metadata: {
      pre_tokens: 25, post_tokens: 4, duration_ms: 22, cumulative_dropped_tokens: 21,
      trigger: 'manual', user_context: 'keep active task',
    },
  };
  line(id, boundary);
  line(id, boundary);
  line(id, { type: 'user', isCompactSummary: true, uuid: 'summary', message: { content: 'summary for later' } });
  for (const subtype of ['task_started', 'task_progress', 'task_notification', 'background_tasks_changed']) {
    line(id, { type: 'system', subtype, task_id: 't' });
  }
  finish(id);
  bridge._handleFrontendReady(binding.page.view);
  assert.deepEqual(rows().map(row => row.type), ['user', 'system', 'user']);
  assert.deepEqual(rows()[1].raw.compactMetadata, {
    preTokens: 25, postTokens: 4, durationMs: 22, cumulativeDroppedTokens: 21,
    trigger: 'manual', userContext: 'keep active task',
  });
  assert.equal(rows()[2].content, 'summary for later');
  assert.equal(callback('onTaskEvent').length, 4);
});

test('replayed follow-ups stay visually distinct from the foreground and from later background replies', async t => {
  const { bridge, binding, send, writes, line, process: emit, finish, rows } = await preview(t);
  await send('send_message', { text: 'first' });
  const { id } = writes.at(-1);
  line(id, '[SESSION_ID] native');
  line(id, '[CONTENT_DELTA] "foreground"');
  finish(id);
  const append = (key, text) => emit('inter_turn_message', {
    message: { type: 'assistant', uuid: text, message: { id: key, content: [{ type: 'text', text }] } },
  });
  emit('claude_follow_up_activity', { active: true });
  append('1', 'alpha');
  append('1', 'beta');
  append('2', 'gamma');
  emit('claude_follow_up_activity', { active: false });
  emit('claude_follow_up_activity', { active: true });
  append('3', 'later');
  emit('claude_follow_up_activity', { active: false });
  bridge._handleFrontendReady(binding.page.view);
  const [foreground, a, b, c] = rows().filter(row => row.type === 'assistant');
  assert.equal(a.content, 'alpha\nbeta');
  assert.notEqual(foreground.__turnId, a.__turnId);
  assert.equal(a.__turnId, b.__turnId);
  assert.notEqual(b.__turnId, c.__turnId);
});
