import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

async function nativePage(t, legacy) {
  const { bridge, vscode, root, children } = activatePreview(t, process.env.CCGUI_PACKAGED, legacy);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  assert.ok(await page.send('create_new_session', { provider: 'codex' }));
  const events = (name = 'onCodexRuntimeEvent') => page.messages.filter(message => message.name === name)
    .map(message => JSON.parse(message.args[0]));
  const receipts = () => events('onCodexInteractionResponse');
  const done = () => waitFor('native operation to finish', () => !page.active().length);
  return { ...page, events, receipts, done, native: bridge._codex, children, bridge, cwd: join(root, 'P') };
}

test('native plan, execution, review and compact travel through the daemon with matching receipts', async t => {
  const p = await nativePage(t, false);
  const settings = { permissionMode: 'plan', collaborationMode: 'plan', approvalPreset: 'request',
    sandboxSelection: 'workspace-write', sandboxSource: 'default' };
  const selection = p.send('codex_update_settings', { requestId: 'selection', settings });
  // /plan with a prompt does not wait for React to commit the new mode.
  const prompt = p.send('send_message', { text: 'demo-plan', permissionMode: 'plan', model: 'gpt-5.4' });
  assert.ok(await selection);
  assert.ok(await prompt);
  await p.done();
  assert.ok(p.receipts().find(r => r.requestId === 'selection' && !r.applied));
  assert.ok(p.receipts().find(r => r.effective?.collaborationMode === 'plan'));
  const threadId = p.binding().sessionId;
  assert.ok(threadId);
  const plan = p.events().find(e => e.kind === 'planUpdated' && e.payload.authoritative);
  assert.ok(plan?.payload.item.text);
  const request = { threadId, planText: plan.payload.item.text, planItemId: plan.payload.item.id };
  assert.equal(await p.send('execute_codex_plan', { ...request, requestId: 'forged', planText: 'other' }), false);
  assert.equal(p.receipts().at(-1).outcome, 'failed');
  await p.reload();
  for (const [event, expected] of [
    ['execute_codex_plan', /离线计划执行完成/], ['codex_review', /离线审查完成/], ['codex_compact', /已压缩|离线压缩摘要/],
  ]) {
    const requestId = event + '-id';
    assert.ok(await p.send(event, { ...request, requestId }), event);
    await p.done();
    const receipt = p.receipts().find(r => r.requestId === requestId);
    assert.equal(receipt.requestType, event);
    assert.equal(receipt.outcome, 'completed');
    assert.equal(receipt.threadId, threadId);
    assert.match(JSON.stringify(p.messages), expected);
  }
});

test('native proposed diff precedes approval and a live edit can be reversed after reload', async t => {
  const p = await nativePage(t, true);
  const filePath = join(p.cwd, 'one.js');
  const read = () => readFileSync(filePath, 'utf8');
  execFileSync('git', ['init', '-q'], { cwd: p.cwd });
  execFileSync('git', ['add', 'one.js'], { cwd: p.cwd });
  const before = read().replace("'user'", "'mine'");
  writeFileSync(filePath, before);
  const active = () => p.events().filter(e => e.kind === 'interactionRequested' && !e.resolved);
  const attempt = async decision => {
    const count = active().length;
    assert.ok(await p.send('send_message', { text: 'demo-edit' }));
    await waitFor('file change approval', () => active().length > count);
    const event = active().at(-1);
    assert.match(JSON.stringify(event.payload.params), /-const value = 1;/);
    assert.match(JSON.stringify(event.payload.params), /\+const value = 2;/);
    assert.equal(read(), before);
    const { interactionKey, channelId, dialogToken, deliverySequence } = event;
    assert.ok(await p.send('codex_interaction_response', { interactionKey, channelId, dialogToken, deliverySequence, result: { decision } }));
    await p.done();
    return event.itemId;
  };
  await attempt('decline');
  assert.equal(read(), before);
  const toolUseId = await attempt('accept');
  assert.equal(read(), before.replace('1;', '2;'));
  assert.ok(await p.send('codex_read_workspace_diff'));
  assert.match(p.events('onCodexWorkspaceDiff').at(-1).unstaged, /\+const value = 2;/);
  await p.reload();
  const undo = { requestId: 'undo', provider: 'codex', sessionId: p.binding().sessionId, filePath, status: 'M',
    operations: [{ toolUseId, oldString: 'const value = 1;', newString: 'const value = 2;' }] };
  await p.send('undo_file_changes', undo);
  const result = JSON.parse(p.messages.findLast(m => m.type === 'undo_file_result').content);
  assert.equal(result.requestId, 'undo');
  assert.equal(result.success, true);
  assert.equal(read(), before);
});

test('a changed patch withdraws an outstanding approval and never edits the file', async t => {
  const p = await nativePage(t, false);
  const filePath = join(p.cwd, 'one.js');
  const original = readFileSync(filePath, 'utf8');
  assert.ok(await p.send('send_message', { text: 'demo-edit' }));
  const opened = () => p.events().find(e => e.kind === 'interactionRequested' && !e.resolved);
  await waitFor('file approval', opened);
  const { interactionKey, dialogToken, deliverySequence, threadId, turnId, itemId, channelId,
    sessionEpoch, runtimeGeneration } = opened();
  const update = { provider: 'codex', kind: 'item/fileChange/patchUpdated', threadId, turnId, channelId,
    sessionEpoch, runtimeGeneration, payload: { itemId, changes: [
      { path: filePath, kind: 'update', diff: '@@ -2 +2 @@\n-const value = 1;\n+const value = 3;\n' },
    ] } };
  p.native.packet(p.binding(), { event: 'codex_event', details: update });
  assert.equal(await p.send('codex_interaction_response', {
    interactionKey, dialogToken, deliverySequence, result: { decision: 'accept' },
  }), false);
  await p.done();
  assert.equal(readFileSync(filePath, 'utf8'), original);
  assert.ok(p.receipts().some(r => r.requestType === 'codex_preview_changed'));
});

for (const event of ['execute_codex_plan', 'codex_review', 'codex_compact']) {
  test(event + ' settles a daemon loss exactly once while Claude retains its own turn', async t => {
    const p = await nativePage(t, false);
    assert.ok(await p.send('set_codex_collaboration_mode', 'plan'));
    assert.ok(await p.send('send_message', { text: 'demo-plan-hold-control' }));
    await p.done();
    const plan = p.events().find(e => e.kind === 'planUpdated' && e.payload.authoritative);
    assert.ok(plan);
    const threadId = p.binding().sessionId;
    const other = openPage(p.bridge);
    await other.reload();
    assert.ok(await other.send('send_message', { text: 'hold' }));
    const claude = other.active()[0];
    assert.ok(claude);
    const requestId = event + '-disconnect';
    const operation = p.send(event, {
      threadId, requestId, planText: plan.payload.item.text, planItemId: plan.payload.item.id,
    });
    await waitFor('native control accepted', () => p.events().some(e => e.kind === 'turnStarted' && e.turnId !== plan.turnId));
    const prior = p.events().length;
    p.children[0].kill('SIGKILL');
    assert.equal(await operation, false);
    await p.done();
    assert.ok(p.events().slice(prior).some(e => e.kind === 'runtimeReset' && e.threadId === threadId));
    assert.equal(p.receipts().find(r => r.requestId === requestId)?.outcome, 'failed');
    assert.equal(other.active()[0], claude);
    await p.reload();
    assert.equal(p.active().length, 0);
    assert.ok(await p.send('send_message', { text: 'recover' }));
    await p.done();
    assert.equal(p.binding().sessionId, threadId);
    assert.equal(p.receipts().filter(r => r.requestId === requestId).length, 1);
    assert.equal(other.active()[0], claude);
    assert.ok(await other.send('interrupt_session'));
  });
}
