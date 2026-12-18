import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

// Also runnable as node scripts/runtime-c-integration.test.mjs <unpacked VSIX extension>.
// Only VS Code and the SDK boundary are synthetic. The real host spawns daemon.js.
const packaged = process.argv[2];

test('fresh Claude pages cannot inherit the legacy shared mode or accept a stale bypass on send', async t => {
  const { bridge, vscode, children } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  await bridge.context.globalState.update('ccg.permission_mode', 'bypassPermissions');
  const first = openPage(bridge);
  await first.reload();
  assert.equal(first.binding().mode, 'default');
  assert.ok(await first.send('set_mode', 'bypassPermissions'));
  assert.equal(first.binding().mode, 'bypassPermissions');
  assert.ok(await first.send('set_mode', 'default'));
  const second = openPage(bridge);
  await second.reload();
  const state = second.messages.findLast(m => m.name === 'applyBackendTabState');
  assert.equal(JSON.parse(state.args[0]).permissionMode, 'default');
  assert.equal(await second.send('send_message', { text: 'hold', permissionMode: 'bypassPermissions' }), false);
  assert.equal(children.length, 0);
  assert.equal(second.binding().mode, 'default');
  assert.ok(await second.send('send_message', { text: 'hold' }));
  assert.equal(bridge._sessions.request(second.active()[0]).sent.permissionMode, 'default');
  assert.ok(await second.send('interrupt_session'));
  assert.equal(bridge.context.globalState.get('ccg.permission_mode'), 'bypassPermissions');
});

test('Claude preview isolates concurrent pages across real IPC, stop, reload, crash and explicit restart', async t => {
  const { bridge, vscode, children } = activatePreview(t, packaged);
  const p = openPage(bridge), q = openPage(bridge);
  await Promise.all([p.reload(), q.reload()]);
  assert.equal(await p.chat('hold', 'sonnet', 'YQ=='), false);
  assert.equal(children.length, 0, 'untrusted page must not launch the SDK');
  vscode.workspace.isTrusted = true;
  assert.deepEqual(await Promise.all([p.chat('approve', 'sonnet', 'YQ=='), q.chat('hold', 'opus', 'Yg==')]), [true, true]);
  await waitFor('only P to receive the approval', () => p.dialogs().length === 1);
  assert.equal(children.length, 2);
  assert.equal(q.dialogs().length, 0);
  const [pRequest] = p.active(), [qRequest] = q.active();
  assert.equal(bridge._sessions.request(pRequest).sent.model, 'sonnet');
  assert.equal(bridge._sessions.request(qRequest).sent.model, 'opus');
  assert.equal(rows(p)[0].raw.message.content[0].source.data, 'YQ==');
  assert.equal(rows(q)[0].raw.message.content[0].source.data, 'Yg==');
  const [dialog] = p.dialogs();
  const answer = { channelId: dialog.channelId, dialogToken: dialog.dialogToken, allow: true };
  assert.equal(await q.send('permission_decision', answer), false);
  assert.equal(await q.send('interrupt_session', { targetRequestIds: [pRequest] }), true);
  await waitFor('only Q to stop', () => !q.active().length);
  assert.deepEqual(p.active(), [pRequest]);
  assert.equal(await q.send('create_new_session', { provider: 'claude', transitionToken: 'next' }), true);
  await p.reload();
  assert.deepEqual(p.dialogs(), [dialog, dialog], 'reload preserves request identity and deadline');
  await p.send('permission_decision', answer, 1);
  assert.equal(bridge._permissionIpc.pendingShows.size, 1);
  assert.equal(await p.send('permission_decision', answer), true);
  await waitFor('approved result', () => !p.active().length);
  assert.match(JSON.stringify(p.messages), /已允许/);
  assert.doesNotMatch(JSON.stringify(q.messages), /已允许/);

  assert.equal(await q.send('send_message', { text: 'approve' }), true);
  await waitFor('a new Q approval', () => q.dialogs().length === 1);
  const crashing = children.find(child => child.pid === bridge._daemons.pid(q.binding()));
  assert.ok(crashing.kill('SIGKILL'));
  await waitFor('Q request cleanup', () => !q.active().length);
  assert.equal(bridge._permissionIpc.pendingShows.size, 0);
  assert.equal(bridge._permissionIpc.executions.size, 0);
  assert.equal(bridge._daemons.pid(q.binding()), undefined);
  assert.equal(children.length, 3, 'a crash must not cause a retry');
  assert.equal(rows(q).at(-1)?.type, 'error');
  assert.equal(await q.send('send_message', { text: 'quick' }), true);
  await waitFor('explicit recovery', () => !q.active().length);
  assert.equal(children.length, 4);
  assert.equal(q.dialogs().length, 1, 'original approval was not replayed');
  assert.match(JSON.stringify(q.messages), /离线回复/);
  assert.equal(bridge._daemons.pid(p.binding()), children[0].pid);
});

function callbacks(page, name) {
  return page.messages.filter(msg => msg.name === name).map(msg => JSON.parse(msg.args[0]));
}

function rows(page) {
  return callbacks(page, 'updateMessages').at(-1) ?? [];
}

async function readyToSteer(t, legacy) {
  const { bridge, vscode } = activatePreview(t, packaged, legacy);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  assert.equal(await page.send('send_message', { text: 'hold' }), true);
  await waitFor('session identity', () => !!page.binding().sessionId);
  assert.equal(await page.send('steerCapabilitiesRequest'), true);
  await waitFor('capability receipt', () => callbacks(page, 'onSteerCapabilities').length);
  assert.equal(callbacks(page, 'onSteerCapabilities').at(-1).steer, !legacy);
  return page;
}

for (const [text, expected, reason] of [
  ['fold', 'folded'],
  ['defer', 'undelivered', 'deferred_to_next_turn'],
  ['reject', 'undelivered', 'cancelled'],
  ['unconfirmed', 'undelivered', 'cancel_refused_disposed'],
  ['legacy', 'rejected', 'unsupported_cli_version'],
]) {
  test('real daemon steer through the preview host: ' + text, async t => {
    const legacy = text === 'legacy';
    const page = await readyToSteer(t, legacy);
    const steerId = 'attempt-' + text;
    const receipts = () => callbacks(page, 'onSteerReceipt').filter(receipt =>
      receipt.steerId === steerId && receipt.status !== 'accepted');
    assert.equal(await page.send('steer_message', { steerId, text }), !legacy);
    await waitFor('settlement', () => receipts().length);
    const [terminal] = receipts();
    assert.equal(terminal.status, expected);
    assert.equal(terminal.reason, reason);
    assert.equal(terminal.sessionId, page.binding().sessionId);
    if (legacy) assert.equal(await page.send('interrupt_session'), true);
    await waitFor('foreground and follow-up complete', () => !page.active().length && !page.binding().followUpId);
    assert.equal(receipts().length, 1);
    await page.reload();
    const steered = rows(page).filter(row => row.raw?.steerId === steerId);
    if (legacy || text === 'reject') return assert.deepEqual(steered, []);
    assert.equal(steered.length, 1);
    assert.equal(steered[0].content, text);
    if (text === 'defer') {
      assert.ok(steered[0].steerDeferred);
      assert.equal(rows(page).filter(row => row.__interTurn).length, 1);
    }
    if (text === 'unconfirmed') assert.ok(steered[0].steerUnconfirmed);
    if (text === 'fold') assert.ok(steered[0].steered);
  });
}

test('a native background turn survives reload and can be stopped without resending the steer', async t => {
  const page = await readyToSteer(t, false);
  const steerId = 'background';
  assert.equal(await page.send('steer_message', { steerId, text: 'defer hold' }), true);
  await waitFor('foreground ending before follow-up', () => !page.active().length && !!page.binding().followUpId);
  assert.equal(await page.send('send_message', { text: 'unsafe duplicate' }), false);
  await page.reload();
  assert.equal(await page.send('interrupt_session'), true);
  await waitFor('background stop', () => !page.binding().followUpId);
  assert.equal(await page.send('send_message', { text: 'quick' }), true);
  await waitFor('next manual turn', () => !page.active().length);
  assert.equal(rows(page).filter(row => row.raw?.steerId === steerId).length, 1);
  assert.match(rows(page).at(-1).content, /离线回复/);
});

for (const legacy of [false, true]) {
  test('Ultracode requires native confirmation on ' + (legacy ? 'legacy' : 'current') + ' SDK', async t => {
    const { bridge, children, vscode } = activatePreview(t, packaged, legacy);
    vscode.workspace.isTrusted = true;
    const page = openPage(bridge);
    await page.reload();
    assert.equal(await page.send('send_message', { text: 'quick', claudeUltracode: true }), !legacy);
    await waitFor('Ultracode response', () => !page.active().length);
    if (legacy) {
      assert.equal(children.length, 0);
      assert.deepEqual(rows(page), []);
    } else {
      assert.match(rows(page).at(-1).content, /离线回复 Ultracode/);
    }
  });
}

test('a real daemon context read returns to the requested dialog without starting a chat', async t => {
  const { bridge, vscode, children } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  await page.send('get_context_usage', { model: 'sonnet', requestId: 'context-9' });
  await waitFor('read-only context receipt', () => page.messages.some(m =>
    m.name === 'showContextUsageDialog' || m.name === 'onContextUsageError'));
  const [result] = callbacks(page, 'showContextUsageDialog');
  assert.equal(result?.requestId, 'context-9');
  assert.equal(result.data.totalTokens, 29);
  assert.equal(children.length, 1);
  assert.deepEqual(page.active(), []);
  assert.deepEqual(rows(page), []);
});
