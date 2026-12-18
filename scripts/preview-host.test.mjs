import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bridgeFixture } from './test/bridge-fixture.mjs';

function preview(trusted = true) {
  const workspace = { isTrusted: trusted, getConfiguration: () => ({ inspect: () => ({}) }) };
  const fixture = bridgeFixture(process.cwd(), {}, workspace);
  const { bridge, webview, messages } = fixture;
  bridge._preview = true;
  bridge._dispatcher = bridge._createDispatcher();
  let seq = 0;
  const send = async payload => {
    const requestId = String(++seq);
    await bridge.handleWebviewMessage({ type: 'bridge', payload, requestId, epoch: 1, revision: 1 }, webview);
    return messages.find(m => m.type === 'bridge_result' && m.requestId === requestId)?.success;
  };
  return { ...fixture, send, workspace, async ready() {
    await bridge.handleWebviewMessage({ type: 'page_open', epoch: 1 }, webview);
    assert.equal(await send('frontend_ready:'), true);
  } };
}

test('preview rejects unadapted operations before replacing a session, launching a child or updating settings', async () => {
  const { bridge, ready, send, writes, webview, state } = preview();
  await ready();
  const before = bridge._sessions.get(webview);
  for (const event of ['set_provider:codex','set_provider:unknown','create_new_session:{"provider":"grok"}',
    'load_session:{"provider":"codex","sessionId":"test"}','send_message:{"provider":"codex","text":"x"}',
    'delete_session:{}','set_streaming_enabled:false','set_claude_config_dir:{"path":"/tmp"}',
    'undo_file:{}','install_dependency:{}','restart_session:', 'load_history_data:codex']) {
    assert.equal(await send(event), false, event);
    assert.equal(bridge._sessions.get(webview), before);
    assert.equal(before.provider, 'claude');
  }
  assert.deepEqual(writes, []);
  assert.equal(state.size, 0);
});

test('preview binds options to one page, ignores workspace settings and requires trusted cwd', async () => {
  const { bridge, ready, send, writes, webview, state, workspace } = preview(false);
  await ready();
  const q = { postMessage() {} };
  bridge.registerWebview(q);
  assert.equal(await send('set_model:opus'), true);
  assert.equal(await send('set_mode:plan'), true);
  assert.equal(await send('set_mode:bogus'), false);
  assert.equal(await send('send_message:{"text":"hi"}'), false);
  assert.deepEqual(writes, []);
  workspace.isTrusted = true;
  assert.equal(bridge._sessions.get(webview).mode, 'plan');
  assert.equal(bridge._sessions.get(q).mode, 'default');
  assert.equal(bridge._sessions.get(q).model, '');
  assert.equal(state.size, 0);
});

test('Claude directory resolves machine settings only and rejects switching accounts on a bound session', async t => {
  const { loadHost } = await import('./test/load-host.mjs');
  const { sessionProfile } = await import('./test/session-profile.mjs');
  const { join } = await import('node:path');
  const { rmSync } = await import('node:fs');
  const { root } = sessionProfile({ preview: true });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const config = { globalValue: join(root, 'P'), workspaceValue: join(root, 'Q') };
  const { claudeConfigDirectory, bindClaudeConfig } = loadHost('src/bridge/services/claudeConfigDirectory.ts',
    { workspace: { getConfiguration: () => ({ inspect: () => config }) } });
  const owner = {};
  assert.equal(claudeConfigDirectory(), join(root, 'P'));
  assert.ok(bindClaudeConfig(owner, ''));
  config.globalValue = join(root, 'Q');
  assert.equal(bindClaudeConfig(owner, ''), false);
  assert.ok(bindClaudeConfig({}, ''));
  config.globalValue = 'relative';
  assert.equal(bindClaudeConfig({}, ''), false);
  assert.throws(claudeConfigDirectory);
});

test('permission mode changes cannot modify a running turn or silently relax its next turn', async () => {
  const { bridge, ready, send, writes, webview } = preview();
  await ready();
  const page = bridge._sessions.get(webview);
  assert.equal(await send('send_message:{"text":"test","clientMessageId":"safe"}'), true);
  assert.equal(await send('set_mode:bypassPermissions'), false);
  assert.equal(page.mode, 'default');
  assert.equal(writes.length, 1);
  bridge._handleDaemonLine({ id: writes[0].id, done: true, success: true });
  assert.equal(await send('set_mode:plan'), true);
  assert.equal(page.mode, 'plan');
});

test('context usage binds the SDK response or failure to its original dialog and rejects stale or malformed results', async t => {
  const { bridge, ready, send, messages, writes, workspace } = preview();
  await ready();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const query = requestId => send('get_context_usage:' + JSON.stringify({ requestId }));
  const errors = () => messages.filter(m => m.name === 'onContextUsageError').map(m => m.args[1]);
  const results = () => messages.filter(m => m.name === 'showContextUsageDialog').map(m => JSON.parse(m.args[0]));
  await query('first');
  await query('second');
  const [a,b] = writes;
  const data = { totalTokens: 24, maxTokens: 1024, categories: [] };
  const line = JSON.stringify({ success: true, requestId: 'untrusted', data });
  bridge._handleDaemonLine({ id: b.id, line });
  bridge._handleDaemonLine({ id: b.id, done: true, success: true });
  bridge._handleDaemonLine({ id: a.id, done: true, success: false });
  assert.deepEqual(results(), [{ success: true, requestId: 'second', data }]);
  assert.deepEqual(errors(), ['first']);
  await query('malformed');
  bridge._handleDaemonLine({ id: writes[2].id, line: '{"success":true,"data":{"categories":{}}}' });
  bridge._handleDaemonLine({ id: writes[2].id, done: true, success: true });
  await query('late');
  t.mock.timers.tick(60001);
  bridge._handleDaemonLine({ id: writes[3].id, line });
  assert.equal(bridge._sessions.request(writes[3].id), undefined);
  workspace.isTrusted = false;
  await query('untrusted');
  assert.equal(writes.length, 4);
  assert.equal(results().length, 1);
  assert.deepEqual(errors(), ['first', 'malformed', 'late', 'untrusted']);
});
