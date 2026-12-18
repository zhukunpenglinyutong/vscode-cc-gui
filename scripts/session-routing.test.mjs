import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { loadHost } from './test/load-host.mjs';

function surfaces() {
  const { bridge, writes, state } = bridgeFixture(process.cwd());
  const { UsageStatisticsService } = loadHost('src/bridge/services/UsageStatisticsService.ts');
  bridge._usageStatistics = new UsageStatisticsService(bridge.context, () => process.cwd());
  bridge._dispatcher = bridge._createDispatcher();
  function page() {
    const messages = [];
    const webview = { postMessage: message => messages.push(message) };
    bridge.registerWebview(webview);
    const send = (event, value = '') => bridge.handleWebviewMessage({ type: 'bridge',
      payload: event + ':' + (typeof value === 'string' ? value : JSON.stringify(value)) }, webview);
    return { webview, messages, send };
  }
  const p = page(), q = page();
  bridge._webview = q.webview;
  const line = (id, line) => bridge._handleDaemonLine({ id, line });
  const finish = (id, cost) => {
    line(id, '[MESSAGE] ' + JSON.stringify({ type: 'result', usage: { input_tokens: cost }, total_cost_usd: cost }));
    bridge._handleDaemonLine({ id, done: true, success: true });
  };
  return { p, q, bridge, line, finish, state, writes };
}

async function startPair({ p, q, writes }) {
  await p.send('set_model', 'p-model');
  await q.send('set_provider', 'codex');
  await q.send('set_model', 'q-model');
  for (const [page, data] of [[p, 'YQ=='], [q, 'Yg==']]) {
    await page.send('send_message_with_attachments', {
      text: 'same', attachments: [{ fileName: 'a.png', mediaType: 'image/png', data }],
      pageId: 'forged', cwd: '/untrusted', workspacePath: '/untrusted',
    });
  }
  return writes.map(item => item.id);
}

test('same text, different attachments and reverse completion preserve native IDs, models, cost and titles', async () => {
  const f = surfaces();
  const { p, q, bridge, line, finish, writes, state } = f;
  const [a, b] = await startPair(f);
  assert.deepEqual(writes.map(w => [w.method, w.params.model, w.params.attachments[0].data, w.params.cwd]), [
    ['claude.sendWithAttachments', 'p-model', 'YQ==', process.cwd()],
    ['codex.send', 'q-model', 'Yg==', process.cwd()],
  ]);
  line(a, '[SESSION_ID] shared');
  line(b, '[THREAD_ID] shared');
  line(a, '[CONTENT_DELTA] "alpha"');
  line(b, '[CONTENT_DELTA] "beta"');
  line(b, '[MESSAGE] ' + JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 47 } } }));
  finish(b, 2);
  finish(a, 1);
  for (const [id, title] of [[a, 'first'], [b, 'second']]) {
    bridge._handleDaemonLine({ type: 'daemon', event: 'title_generated', id, sessionId: 'shared', title });
  }
  assert.deepEqual(state.get('ccg.usageStats').sessions.map(s => [s.model, s.cost]), [['q-model', 2], ['p-model', 1]]);
  const [day] = Object.values(state.get('ccg.usageStats').dailyMap);
  assert.equal(day.inputTokens, 3);
  assert.equal(day.cost, 3);
  assert.equal(Object.keys(state.get('ccg.userInputBySession')).length, 2);
  assert.match(JSON.stringify(p.messages), /first/);
  assert.doesNotMatch(JSON.stringify(p.messages), /second|beta/);
  assert.match(JSON.stringify(q.messages), /second/);
  assert.doesNotMatch(JSON.stringify(q.messages), /first|alpha/);
});

test('new session on the focused page preserves the other page, closing drops late output', async () => {
  const f = surfaces();
  const { p, q, bridge, line, finish, state } = f;
  const [a, b] = await startPair(f);
  line(a, '[SESSION_ID] p');
  line(a, '[MODEL] frozen');
  await q.send('create_new_session');
  line(b, '[CONTENT_DELTA] "obsolete"');
  line(a, '[CONTENT_DELTA] "live"');
  finish(a, 3);
  assert.equal(state.get('ccg.usageStats').sessions[0]?.model, 'frozen');
  assert.ok(p.messages.some(m => m.content === 'live'));
  assert.ok(!q.messages.some(m => m.content === 'obsolete'));
  await p.send('send_message', { text: 'again', sessionId: 'p' });
  const id = f.writes.at(-1).id;
  bridge.unregisterWebview(p.webview);
  const before = [...q.messages];
  line(id, '[CONTENT_DELTA] "closed"');
  line(id, '[SEND_ERROR] closed');
  bridge._handleDaemonLine({ type: 'daemon', event: 'title_generated', id, sessionId: 'p', title: 'closed' });
  assert.deepEqual(q.messages, before);
  assert.equal(bridge._resolveWebview(id), undefined);
});

test('a provider or workspace change invalidates previous turns even with the same native ID', async () => {
  const { p, bridge, line, writes } = surfaces();
  for (const provider of ['claude', 'codex']) {
    await p.send('set_provider', provider);
    await p.send('send_message', { text: 'send', provider });
    line(writes.at(-1).id, '[SESSION_ID] identical');
  }
  line(writes[0].id, '[CONTENT_DELTA] "wrong-provider"');
  bridge._changeWorkspace(process.cwd() + '/Q');
  line(writes.at(-1).id, '[CONTENT_DELTA] "wrong-workspace"');
  assert.doesNotMatch(JSON.stringify(p.messages), /wrong-/);
});

test('a conflicting native id cannot take over a second active writer or alter its input', async () => {
  const { p, q, bridge, state, line, writes } = surfaces();
  await p.send('send_message', { text: 'p' });
  await q.send('send_message', { text: 'q' });
  const [a, b] = writes.map(w => w.id);
  line(a, '[SESSION_ID] busy');
  line(b, '[SESSION_ID] busy');
  line(b, '[CONTENT_DELTA] "unowned"');
  assert.equal(bridge._sessions.get(q.webview).sessionId, '');
  assert.equal(bridge._sessions.request(a).phase, 'running');
  assert.ok(!q.messages.some(m => m.content === 'unowned'));
  assert.deepEqual(Object.values(state.get('ccg.userInputBySession')), [['p']]);
  line(a, '[SESSION_ID] wrong');
  assert.equal(bridge._sessions.get(p.webview).sessionId, 'busy');
});

test('text-only result retains measured usage and explicit cost even with later partial counters', async () => {
  const { p, bridge, line, writes, state } = surfaces();
  await p.send('send_message', { text: 'one' });
  const { id } = writes.at(-1);
  line(id, '[SESSION_ID] one');
  line(id, '[USAGE] {"input_tokens":21,"output_tokens":8}');
  line(id, '[MESSAGE] {"type":"result","result":"reply"}');
  const row = () => state.get('ccg.usageStats').sessions[0];
  assert.equal(row().usage.inputTokens, 21);
  line(id, '[MESSAGE] {"type":"result","total_cost_usd":1.5}');
  line(id, '[USAGE] {"output_tokens":0}');
  line(id, '[USAGE] {"input_tokens":-1}');
  bridge._handleDaemonLine({ id, done: true, success: true });
  assert.equal(row().usage.inputTokens, 21);
  assert.equal(row().usage.outputTokens, 0);
  assert.equal(row().cost, 1.5);
});

test('assistant counters survive a terminal message without usage, including the final card', async () => {
  const { p, bridge, line, writes, state } = surfaces();
  await p.send('send_message', { text: 'one' });
  const { id } = writes.at(-1);
  line(id, '[SESSION_ID] one');
  line(id, '[MESSAGE] {"type":"assistant","message":{"usage":{"input_tokens":7},"content":[{"type":"text","text":"ok"}]}}');
  line(id, '[MESSAGE] {"type":"result","result":"ok"}');
  bridge._handleDaemonLine({ id, done: true, success: true });
  assert.equal(state.get('ccg.usageStats').sessions[0].usage.inputTokens, 7);
  const packet = p.messages.find(m => m.type === 'turn_messages');
  assert.equal(JSON.parse(packet.content)[0].turnUsage.input_tokens, 7);
});

test('a native ID delivered after usage attributes the existing turn without charging it again', async () => {
  const { p, bridge, line, writes, state } = surfaces();
  await p.send('send_message', { text: 'one' });
  const { id } = writes.at(-1);
  line(id, '[USAGE] {"input_tokens":4}');
  line(id, '[SESSION_ID] late');
  bridge._handleDaemonLine({ id, done: true, success: true });
  const { sessions, dailyMap } = state.get('ccg.usageStats');
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].sessionId, 'late');
  assert.equal(Object.values(dailyMap)[0].inputTokens, 4);
});
