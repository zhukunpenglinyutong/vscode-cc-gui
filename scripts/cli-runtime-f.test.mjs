import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadHost } from './test/load-host.mjs';

function fixture() {
  const { CliRuntime } = loadHost('src/bridge/services/CliRuntime.ts');
  const writes = [], messages = [];
  const pool = {
    write(owner, request) { writes.push([owner, request]); return true; },
    control(owner, request) { writes.push([owner, request]); return Promise.resolve(true); },
    expireRead() {},
  };
  const runtime = new CliRuntime(pool, '.', () => process.execPath, () => ({}), packet => messages.push(packet));
  return { runtime, writes, messages };
}
const send = { id: 'one', method: 'zcode.send', params: { cliPath: process.execPath }, confirm: true };

test('CLI requests belong to the selected binding and turn, even under reversed terminal events', async () => {
  const { runtime, writes, messages } = fixture();
  const p = { provider: 'zcode' }, q = { provider: 'zcode' };
  assert.equal(runtime.write({ provider: 'pi' }, send), false);
  assert.equal(writes.length, 0);
  assert.equal(runtime.write(p, send), true);
  const packet = (line, owner = p) => runtime.packet(owner, { id: 'one', line });
  packet('[SESSION_ID] scoped');
  packet('[MESSAGE_START]', q);
  assert.deepEqual(messages, []);
  packet('[MESSAGE_START]');
  packet('[MESSAGE_START]');
  packet('[TOOL_RESULT] {"type":"tool_result","tool_use_id":"t","content":"done"}');
  assert.deepEqual(messages.map(m => m.type ?? m.line.slice(0, m.line.indexOf(' '))),
    ['accepted','[SESSION_ID]','[MESSAGE]']);
  assert.equal(await runtime.abort(q, 'one'), false);
  runtime.packet(p, { id: 'one', done: true, success: true });
  runtime.finish('one');
  assert.equal(runtime.write(p, { ...send, id: 'two' }), true);
  packet('[TOOL_RESULT] {"type":"tool_result","tool_use_id":"late","content":"ignored"}');
  runtime.packet(p, { id: 'one', done: true, success: true });
  assert.equal(messages.length, 4);
  assert.equal(await runtime.abort(p, 'one'), false);
  assert.equal(writes.length, 2);
  runtime.release(p);
});

test('Grok quota rejects mismatched owner and late results, and never passes diagnostics to the Webview', async () => {
  const { runtime, messages, writes } = fixture();
  const p = { provider: 'grok', cwd: '/tmp' };
  const first = runtime.quota(p, process.execPath);
  const { id } = writes[0][1];
  const answer = { id, done: true, success: true, result: {
    provider:'grok', present:true, capacity_pct:22, windows:[{id:'monthly',used_pct:22}], error:'sensitive',
  }};
  runtime.packet({ ...p }, answer);
  runtime.release(p);
  assert.equal((await first).unavailable, true);
  runtime.packet(p, answer);
  const next = runtime.quota(p, process.execPath);
  runtime.packet(p, { ...answer, id: writes[1][1].id });
  const quota = await next;
  assert.equal(quota.capacity_pct, 22);
  assert.ok(!JSON.stringify(quota).includes('sensitive'));
  assert.deepEqual(messages, []);
});
