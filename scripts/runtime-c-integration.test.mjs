import assert from 'node:assert/strict';
import { test } from 'node:test';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

// Also runnable as node scripts/runtime-c-integration.test.mjs <unpacked VSIX extension>.
// Only VS Code and the SDK boundary are synthetic. The real host spawns daemon.js.
const packaged = process.argv[2];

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
  const [pid] = p.active(), [qid] = q.active();
  assert.equal(bridge._sessions.request(pid).sent.model, 'sonnet');
  assert.equal(bridge._sessions.request(qid).sent.model, 'opus');
  const [dialog] = p.dialogs();
  const answer = { channelId: dialog.channelId, dialogToken: dialog.dialogToken, allow: true };
  await q.send('permission_decision', answer);
  assert.equal(await q.send('interrupt_session', { targetRequestIds: [pid] }), true);
  await waitFor('only Q to stop', () => !q.active().length);
  assert.deepEqual(p.active(), [pid]);
  assert.equal(await q.send('create_new_session', { provider: 'claude', transitionToken: 'next' }), true);
  await p.reload();
  assert.deepEqual(p.dialogs(), [dialog, dialog], 'reload preserves request identity and deadline');
  await p.send('permission_decision', answer, 1);
  assert.equal(bridge._permissionIpc.pendingShows.size, 1);
  await p.send('permission_decision', answer);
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
  assert.ok(q.messages.some(msg => msg.type === 'send_error'));
  assert.equal(await q.send('send_message', { text: 'quick' }), true);
  await waitFor('explicit recovery', () => !q.active().length);
  assert.equal(children.length, 4);
  assert.equal(q.dialogs().length, 1, 'original approval was not replayed');
  assert.match(JSON.stringify(q.messages), /离线回复/);
  assert.equal(bridge._daemons.pid(p.binding()), children[0].pid);
});
