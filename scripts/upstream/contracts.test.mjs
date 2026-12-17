import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { bridgeFixture } from '../test/bridge-fixture.mjs';
import { repairProfile } from '../test/repair-profile.mjs';
import { shared, local, upstream, checkLedger } from './contracts.mjs';

test('protocol ledger accounts for each original event once and catches a rename', () => {
  assert.deepEqual([shared.length, local.length, upstream.length], [186, 27, 107]);
  assert.equal(new Set([...shared, ...local, ...upstream].map(item => item.name)).size, 320);
  assert.deepEqual(Object.fromEntries(Object.entries(Object.groupBy(upstream, item => item.group))
    .map(([key, items]) => [key, items.length])), { B:4, C:5, D:24, E:27, F:10, G:14, 跳过:3, 选做:20 });
  const names = rows => Object.fromEntries(rows.map(item => [item.name, true]));
  const events = { shared: shared.map(item => item.name), vscodeOnly: names(local), jetbrainsOnly: names(upstream) };
  checkLedger(events);
  events.shared[0] = 'changed_event';
  assert.throws(() => checkLedger(events), /inventory/);
});

test('retired, replaced and waived commands fail once without changing ownership or dispatching', async t => {
  const { root } = repairProfile();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { bridge, webview, messages, state, writes } = bridgeFixture(join(root, 'P'), {},
    { isTrusted: true, getConfiguration: () => ({ inspect: () => ({}) }) });
  bridge._preview = true;
  bridge._dispatcher = bridge._createDispatcher();
  await bridge.handleWebviewMessage({ type: 'page_open', epoch: 1 }, webview);
  const send = payload => bridge.handleWebviewMessage({ type:'bridge', payload, epoch:1, revision:1,
    requestId: String(++sequence) }, webview);
  let sequence = 0;
  await send('frontend_ready:');
  const owner = bridge._sessions.get(webview);
  const rejected = [...shared, ...local, ...upstream]
    .filter(item => ['退役','替代','延期','跳过','选做'].includes(item.group)).map(item => item.name + ':{}');
  for (const payload of [...rejected, 'delete_sessions:["demo-target"]', 'delete_sessions:{"ids":["demo-target"]}',
    'unknown_event:', 'send_message:{"provider":"codex","text":"wrong"}', 'set_mode:invalid']) {
    await send(payload);
    const results = messages.filter(m => m.type === 'bridge_result' && m.requestId === String(sequence));
    assert.deepEqual(results.map(m => m.success), [false], payload);
    assert.notEqual(results[0].code, 'invalid_runtime_configuration', payload);
    assert.equal(bridge._sessions.get(webview), owner);
  }
  assert.equal(owner.mode, 'default');
  assert.deepEqual(writes, []);
  assert.equal(state.size, 0);
});
