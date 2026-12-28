import test from 'node:test';
import assert from 'node:assert/strict';
import { readyChat } from './test/stream-c.mjs';

const base = 'claude-sonnet-5';
const model = base + '[1m]';
const sample = { input_tokens: 2897, cache_read_input_tokens: 582528, cache_creation_input_tokens: 0, output_tokens: 27 };

async function fixture(t) {
  const host = await readyChat(t);
  const { bridge, messages, send, writes } = host;
  const start = async (name = model) => {
    await send('send_message', { model: name, text: 'sample' });
    assert.equal(writes.at(-1).params.model, name);
    return writes.at(-1).id;
  };
  const line = (id, line) => bridge._handleDaemonLine({ id, line });
  const message = (id, raw) => line(id, '[MESSAGE] ' + JSON.stringify(raw));
  const finish = (id, success = true) => bridge._handleDaemonLine({ id, done: true, success });
  const updates = () => messages.filter(m => m.type === 'usage_update').map(m => JSON.parse(m.content));
  const query = async requestId => {
    await send('get_context_usage', { requestId, model });
    assert.equal(writes.at(-1).method, 'claude.getContextUsage');
    return writes.at(-1).id;
  };
  const reply = (id, totalTokens, maxTokens, success = true) => {
    line(id, JSON.stringify({ success: true, data: { categories: [], totalTokens, maxTokens, model: base } }));
    finish(id, success);
  };
  return { ...host, start, line, message, finish, updates, query, reply };
}

test('Claude keeps the requested window for a bare echo, counting cache reads and writes separately from turn billing', async t => {
  const { start, message, finish, updates, line, state, bridge, webview } = await fixture(t);
  const id = await start();
  line(id, '[SESSION_ID] native');
  message(id, { type: 'assistant', message: { model: base, usage: sample, content: [] } });
  assert.deepEqual(updates().at(-1), { usedTokens: 585425, maxTokens: 1000000, percentage: 58.5425 });
  line(id, '[USAGE] {"input_tokens":5,"cache_read_input_tokens":100,"cache_creation_input_tokens":15,"output_tokens":55}');
  message(id, { type: 'result', usage: { input_tokens: 5000, cache_read_input_tokens: 970000,
    cache_creation_input_tokens: 25, output_tokens: 90 }, total_cost_usd: 0.4 });
  finish(id);
  const expected = { usedTokens: 120, maxTokens: 1000000, percentage: 0.012 };
  assert.deepEqual(updates().at(-1), expected);
  const [row] = state.get('ccg.usageStats').sessions;
  assert.equal(row.model, base);
  assert.equal(row.cost, 0.4);
  assert.deepEqual(row.usage, { inputTokens: 5000, outputTokens: 90, cacheReadTokens: 970000,
    cacheWriteTokens: 25, totalTokens: 5090 });
  const count = updates().length;
  bridge._handleFrontendReady(webview);
  assert.equal(updates().length, count + 1);
  assert.deepEqual(updates().at(-1), expected);
});

test('Claude accepts a result-only sample, but never transfers [1m] across model changes or late turns', async t => {
  const { start, line, finish, updates, message } = await fixture(t);
  const first = await start();
  line(first, '[MODEL] ' + base);
  message(first, { type: 'result', usage: sample });
  finish(first);
  assert.equal(updates().at(-1).maxTokens, 1000000);
  const second = await start();
  message(second, { type: 'assistant', message: { model: 'claude-opus-5', usage: sample, content: [] } });
  assert.deepEqual(updates().at(-1), { usedTokens: 585425, maxTokens: 200000, percentage: 100 });
  const before = updates();
  line(first, '[USAGE] {"input_tokens":3}');
  line(second, '[USAGE] {"input_tokens":-1}');
  line(second, '[USAGE] {"input_tokens":9007199254740991,"cache_read_input_tokens":3}');
  finish(second);
  assert.deepEqual(updates(), before);
});

test('reloading after selecting another model or window cannot restore the previous prompt or accept its late dialog', async t => {
  const { bridge, webview, binding, start, line, finish, query, reply, updates } = await fixture(t);
  const select = async name => {
    await bridge.handleWebviewMessage({ type: 'bridge', epoch: 1, revision: 1, payload: 'set_model:' + name }, webview);
    assert.equal(binding.model, name);
  };
  await select(model);
  const id = await start();
  line(id, '[SESSION_ID] native');
  line(id, '[USAGE] ' + JSON.stringify(sample));
  finish(id);
  const late = await query('before-switch');
  const before = updates();
  assert.equal(before.at(-1).usedTokens, 585425);
  await select(base);
  reply(late, 42, 900000);
  bridge._handleFrontendReady(webview);
  await select('claude-opus-5');
  bridge._handleFrontendReady(webview);
  assert.deepEqual(updates(), before);
});

test('only a fresh /context reply supplies an effective window, scoped to this session and long-context selection', async t => {
  const { start, query, reply, updates, finish, line } = await fixture(t);
  const first = await start();
  line(first, '[SESSION_ID] native');
  line(first, '[USAGE] ' + JSON.stringify(sample));
  finish(first);
  const old = await query('old');
  reply(await query('current'), 585425, 900000);
  const expected = { usedTokens: 585425, maxTokens: 900000, percentage: 585425 / 900000 * 100 };
  assert.deepEqual(updates().at(-1), expected);
  reply(old, 21, 200000);
  reply(await query('failed'), 19, 200000, false);
  reply(await query('invalid'), -1, 200000);
  assert.deepEqual(updates().at(-1), expected);
  const late = await query('late');
  const next = await start();
  line(next, '[USAGE] {"input_tokens":9000}');
  reply(late, 22, 200000);
  assert.deepEqual(updates().at(-1), { usedTokens: 9000, maxTokens: 900000, percentage: 1 });
  finish(next);
  const short = await start(base);
  line(short, '[USAGE] {"input_tokens":1000}');
  assert.equal(updates().at(-1).maxTokens, 200000);
  finish(short);
});
