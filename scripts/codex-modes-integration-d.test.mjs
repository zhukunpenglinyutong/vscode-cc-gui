import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { delayedReply } from './test/delayed-reply.mjs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

async function nativePage(t, legacy, workspaceState, legacySandbox) {
  const { bridge, vscode, root, children, commands, providers } = activatePreview(t, process.env.CCGUI_PACKAGED, legacy);
  if (workspaceState) bridge.context.workspaceState = workspaceState;
  if (legacySandbox !== undefined) await bridge.context.globalState.update('ccg.codex_sandbox_mode', legacySandbox);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  assert.ok(await page.send('create_new_session', { provider: 'codex' }));
  const events = (name = 'onCodexRuntimeEvent') => page.messages.filter(message => message.name === name)
    .map(message => JSON.parse(message.args[0]));
  const receipts = () => events('onCodexInteractionResponse');
  const done = () => waitFor('native operation to finish', () => !page.active().length);
  return { ...page, events, receipts, done, native: bridge._codex, children, bridge, cwd: join(root, 'P'),
    vscode, commands, providers };
}

const fullAuto = { permissionMode: 'bypassPermissions', collaborationMode: 'default',
  approvalPreset: 'full-access', sandboxSelection: 'danger-full-access', sandboxSource: 'user' };

const initialAccess = { permissionMode: 'acceptEdits', collaborationMode: 'default',
  approvalPreset: 'request', sandboxSelection: 'danger-full-access', sandboxSource: 'default' };

const suggest = { ...initialAccess, permissionMode: 'default', sandboxSelection: 'workspace-write', sandboxSource: 'user' };

function workspacePreferences() {
  const values = new Map();
  return { get: key => values.get(key), update: async (key, value) => values.set(key, structuredClone(value)) };
}

function tabSurfaces(p) {
  const tabs = [];
  const subscribe = () => ({ dispose() {} });
  function surface(viewType, webview) {
    const messages = [];
    return {
      viewType, visible: true, messages,
      webview: Object.assign(webview, {
        asWebviewUri: () => 'https://test.invalid', cspSource: 'https://test.invalid', onDidReceiveMessage: subscribe,
      }),
      onDidChangeVisibility: subscribe, onDidChangeViewState: subscribe, onDidDispose: subscribe,
    };
  }
  p.vscode.window.createWebviewPanel = () => {
    const tab = surface('ccGui.chatTab', { postMessage: message => tab.messages.push(message) });
    tabs.push(tab);
    return tab;
  };
  const sidebar = (id, page) => p.providers.get(id).resolveWebviewView(surface(id, page.binding().webview));
  return { tabs, sidebar };
}

test('sidebar titles omit the duplicate add button', () => {
  const { commands, menus } = manifest.contributes;
  const addButtons = menus['view/title'].filter(item =>
    commands.some(entry => entry.command === item.command && entry.icon === '$(add)'));
  assert.deepEqual(addButtons, []);
});

test('a fresh Codex workspace runs its first turn with full access and on-request user approval', async t => {
  const p = await nativePage(t, false, workspacePreferences());
  assert.deepEqual(p.receipts().at(-1).selection, initialAccess);
  assert.equal(p.receipts().at(-1).effective, undefined);
  assert.equal(p.events('applyBackendTabState').at(-1).permissionMode, 'acceptEdits');
  assert.ok(await p.send('send_message', { text: 'hello', permissionMode: 'acceptEdits' }));
  await p.done();
  assert.deepEqual(p.receipts().at(-1).effective, {
    sandbox: 'danger-full-access', collaborationMode: 'default', approvalPolicy: 'on-request', approvalsReviewer: 'user',
  });

  assert.ok(await p.send('set_codex_sandbox_selection', { selection: 'workspace-write' }));
  assert.ok(await p.send('create_new_session'));
  assert.deepEqual(p.receipts().at(-1).selection, {
    ...initialAccess, sandboxSelection: 'workspace-write', sandboxSource: 'user',
  });
  assert.ok(await p.send('send_message', { text: 'hello again', permissionMode: 'acceptEdits' }));
  await p.done();
  assert.equal(p.receipts().at(-1).effective.sandbox, 'workspace-write');
});

test('sandboxed-auto narrows a full-access default before the native turn and on reopen', async t => {
  const p = await nativePage(t, false, workspacePreferences());
  assert.ok(await p.send('set_codex_approval_preset', 'sandboxed-auto'));
  assert.ok(await p.send('send_message', { text: 'hello', permissionMode: 'acceptEdits' }));
  await p.done();
  const { effective, selection } = p.receipts().at(-1);
  assert.equal(effective.sandbox, 'workspace-write');
  assert.equal(effective.approvalPolicy, 'never');
  assert.equal(selection.approvalPreset, 'sandboxed-auto');
  assert.equal(selection.sandboxSelection, 'workspace-write');
  assert.equal(await p.send('set_codex_sandbox_selection', { selection: 'danger-full-access' }), false);
  assert.deepEqual(p.receipts().at(-1).selection, selection);
  assert.ok(await p.send('create_new_session'));
  assert.deepEqual(p.receipts().at(-1).selection, selection);
});

test('legacy workspace-write limits the first Codex turn until an explicit workspace choice', async t => {
  const store = workspacePreferences();
  const p = await nativePage(t, false, store, 'workspace-write');
  assert.deepEqual(p.receipts().at(-1).selection, {
    ...initialAccess, sandboxSelection: 'workspace-write', sandboxSource: 'migrated',
  });
  assert.ok(await p.send('send_message', { text: 'hello', permissionMode: 'acceptEdits' }));
  await p.done();
  assert.equal(p.receipts().at(-1).effective.sandbox, 'workspace-write');
  assert.ok(await p.send('codex_update_settings', { settings: fullAuto }));
  assert.ok(await p.send('create_new_session'));
  assert.deepEqual(p.receipts().at(-1).selection, fullAuto);
  p.bridge._changeWorkspace(join(p.cwd, '..', 'Q'));
  assert.equal(p.receipts().at(-1).selection.sandboxSelection, 'workspace-write');
  assert.equal(p.bridge.context.globalState.get('ccg.codex_sandbox_mode'), 'workspace-write');
});

test('damaged legacy or conflicting workspace settings cannot grant unrestricted Codex access', async t => {
  const store = workspacePreferences();
  const p = await nativePage(t, false, store, { bad: true });
  assert.equal(p.receipts().at(-1).selection.sandboxSelection, 'workspace-write');
  store.get = key => key.endsWith('.access') ? { ...initialAccess, approvalPreset: 'sandboxed-auto' } : undefined;
  assert.ok(await p.send('create_new_session'));
  assert.equal(p.receipts().at(-1).selection.permissionMode, 'default');
  assert.equal(p.receipts().at(-1).selection.sandboxSelection, 'workspace-write');
});

test('new tabs use their issuing page and saved Codex options without joining its running turn', async t => {
  const p = await nativePage(t, false, workspacePreferences());
  const { tabs, sidebar } = tabSurfaces(p);
  sidebar('ccGui.mainView', p);
  assert.ok(await p.send('set_model', 'gpt-6.3-astra'));
  assert.ok(await p.send('set_reasoning_effort', 'xhigh'));
  assert.ok(await p.send('codex_update_settings', { settings: fullAuto }));
  assert.ok(await p.send('send_message', { text: 'hold' }));
  await waitFor('Codex turn', () => !!p.binding().sessionId);
  const original = p.binding();
  const pending = p.active();
  const other = openPage(p.bridge);
  sidebar('ccGui.secondaryView', other);
  await other.reload();
  assert.equal(await p.send('create_new_tab', {}, 0), undefined);
  assert.equal(tabs.length, 0);
  assert.ok(await p.send('create_new_tab', { provider: 'claude' }));
  const checkTab = async tab => {
    const binding = p.bridge._sessions.get(tab.webview);
    assert.equal(binding.provider, 'codex');
    assert.notEqual(binding.panelId, original.panelId);
    assert.equal(binding.sessionId, '');
    if (process.env.CCGUI_PACKAGED) assert.match(tab.webview.html, /window\.__INITIAL_TAB_PROVIDER__ = "codex"/);
    await p.bridge.handleWebviewMessage({ type: 'page_open', epoch: 1 }, tab.webview);
    await p.bridge.handleWebviewMessage({ type: 'bridge', epoch: 1, revision: 1, payload: 'frontend_ready:' }, tab.webview);
    const last = name => JSON.parse(tab.messages.findLast(message => message.name === name).args[0]);
    assert.deepEqual(last('onCodexInteractionResponse').selection, fullAuto);
    const state = last('applyBackendTabState');
    assert.equal(state.provider, 'codex');
    assert.equal(state.model, 'gpt-6.3-astra');
    assert.equal(state.reasoningEffort, 'xhigh');
    assert.equal(state.permissionMode, fullAuto.permissionMode);
  };
  await checkTab(tabs[0]);
  p.commands.get('ccGui.newSession')();
  await checkTab(tabs[1]);
  assert.ok(await other.send('create_new_tab'));
  assert.equal(p.bridge._sessions.get(tabs[2].webview).provider, 'claude');
  assert.ok(await p.send('create_new_tab'));
  await checkTab(tabs[3]);
  assert.equal(p.binding(), original);
  assert.deepEqual(p.active(), pending);
  assert.equal(other.binding().mode, 'default');
  assert.ok(await p.send('codex_abort_turn'));
  await p.done();
});

test('Codex restores workspace choices on entry and new chats without mutating open pages', async t => {
  const p = await nativePage(t, false, workspacePreferences());
  const other = openPage(p.bridge);
  await other.reload();
  assert.ok(await other.send('create_new_session', { provider: 'codex' }));
  assert.ok(await p.send('set_model', 'gpt-6.3-astra'));
  assert.ok(await p.send('set_reasoning_effort', 'xhigh'));
  assert.ok(await p.send('codex_update_settings', { requestId: 'mode', settings: fullAuto }));
  const check = () => {
    const tab = p.events('applyBackendTabState').at(-1);
    assert.equal(tab.permissionMode, fullAuto.permissionMode);
    assert.equal(tab.model, 'gpt-6.3-astra');
    assert.equal(tab.reasoningEffort, 'xhigh');
    assert.deepEqual(p.receipts().at(-1).selection, fullAuto);
    assert.equal(p.receipts().at(-1).effective, undefined);
  };
  await p.reload();
  check();
  assert.ok(await p.send('create_new_session'));
  check();
  assert.ok(await p.send('create_new_session', { provider: 'claude' }));
  assert.equal(p.binding().mode, 'default');
  assert.ok(await p.send('create_new_session', { provider: 'codex' }));
  check();
  await other.reload();
  assert.equal(other.binding().mode, initialAccess.permissionMode);
  assert.equal(other.binding().model, '');
  assert.equal(other.binding().effort, '');
  assert.ok(await p.send('send_message', { text: 'hello', permissionMode: fullAuto.permissionMode }));
  await p.done();
  assert.ok(p.receipts().some(r => r.effective?.sandbox === 'danger-full-access'));
  const { panelId, webview } = p.binding();
  assert.ok(await p.send('set_load_history_on_startup', { loadHistoryOnStartup: false }));
  p.bridge.unregisterWebview(webview);
  const reopened = openPage(p.bridge);
  assert.equal(p.bridge.restorePage(reopened.binding().webview, { ccguiPanel: panelId }), 'codex');
  await reopened.reload();
  assert.equal(reopened.binding().mode, fullAuto.permissionMode);
  assert.equal(reopened.binding().model, 'gpt-6.3-astra');
  assert.equal(reopened.binding().effort, 'xhigh');
});

test('switching workspace roots clears the Codex selection and only restores a complete valid scope', async t => {
  const store = workspacePreferences();
  const p = await nativePage(t, false, store);
  assert.ok(await p.send('set_model', 'gpt-6.3-astra'));
  assert.ok(await p.send('set_reasoning_effort', 'xhigh'));
  assert.ok(await p.send('codex_update_settings', { settings: fullAuto }));
  p.bridge._changeWorkspace(join(p.cwd, '..', 'Q'));
  const tab = () => p.events('applyBackendTabState').at(-1);
  assert.equal(tab().permissionMode, initialAccess.permissionMode);
  assert.equal(tab().model, '');
  assert.equal(tab().reasoningEffort, '');
  assert.deepEqual(p.receipts().at(-1).selection, initialAccess);
  p.bridge._changeWorkspace(p.cwd);
  assert.deepEqual(p.receipts().at(-1).selection, fullAuto);
  assert.equal(tab().model, 'gpt-6.3-astra');
  const read = store.get;
  store.get = key => typeof read(key) === 'object' ? { permissionMode: 'bypassPermissions' } : 'bad value';
  assert.ok(await p.send('create_new_session'));
  assert.equal(tab().permissionMode, 'default');
  assert.equal(p.receipts().at(-1).selection.sandboxSelection, 'workspace-write');
  assert.equal(tab().model, '');
  assert.equal(tab().reasoningEffort, '');
});

test('failed workspace writes do not promote a rejected Codex selection', async t => {
  const store = workspacePreferences();
  const p = await nativePage(t, false, store);
  assert.ok(await p.send('codex_update_settings', { settings: suggest }));
  assert.ok(await p.send('set_model', 'gpt-5.4'));
  assert.ok(await p.send('set_reasoning_effort', 'medium'));
  store.update = async () => { throw new Error('write failed'); };
  assert.equal(await p.send('set_model', 'gpt-6.3-astra'), false);
  assert.equal(await p.send('set_reasoning_effort', 'xhigh'), false);
  assert.equal(await p.send('codex_update_settings', { settings: fullAuto }), false);
  assert.equal(p.binding().mode, 'default');
  assert.equal(p.binding().model, 'gpt-5.4');
  assert.equal(p.binding().effort, 'medium');
  assert.equal(p.receipts().at(-1).blocked, true);
  assert.ok(await p.send('create_new_session'));
  assert.equal(p.binding().mode, 'default');
  assert.deepEqual(p.receipts().at(-1).selection, suggest);
  assert.equal(p.binding().model, 'gpt-5.4');
  assert.equal(p.binding().effort, 'medium');
});

test('pending storage and out-of-order native receipts never give another page unintended full access', async t => {
  const store = workspacePreferences();
  const p = await nativePage(t, false, store);
  assert.ok(await p.send('codex_update_settings', { settings: suggest }));
  const enter = async () => {
    const page = openPage(p.bridge);
    await page.reload();
    assert.ok(await page.send('create_new_session', { provider: 'codex' }));
    return page;
  };
  const q = await enter();
  const update = store.update;
  const writing = delayedReply();
  const finish = delayedReply();
  store.update = async (key, value) => {
    await update(key, value);
    if (value?.permissionMode === 'bypassPermissions') {
      writing.resolve();
      await finish.promise;
    }
  };
  const pending = p.send('codex_update_settings', { settings: fullAuto });
  await writing.promise;
  const during = await enter();
  finish.resolve();
  assert.ok(await pending);
  assert.equal(during.binding().mode, 'default');
  const earlier = delayedReply();
  const later = delayedReply();
  p.native.modes.call = owner => owner === p.binding() ? earlier.promise : later.promise;
  const old = p.send('codex_update_settings', { settings: fullAuto });
  const latest = q.send('codex_update_settings', { settings: { permissionMode: 'plan', collaborationMode: 'plan' } });
  later.resolve({ revision: 1, applied: false });
  assert.ok(await latest);
  earlier.resolve({ revision: 2, applied: false });
  assert.ok(await old);
  assert.equal(p.binding().mode, 'bypassPermissions');
  assert.equal(q.binding().mode, 'plan');
  assert.equal((await enter()).binding().mode, 'plan');
});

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

async function steerTarget(p) {
  assert.ok(await p.send('send_message', { text: 'hold' }));
  await waitFor('native turn', () => p.events().some(event => event.kind === 'turnStarted'));
  assert.equal(await p.send('steerCapabilitiesRequest', 'probe-1'), true);
  const probe = p.events('onSteerCapabilities').at(-1);
  assert.equal(probe.requestId, 'probe-1');
  assert.equal(probe.steer, true);
  const { sessionId, threadId, turnId, runtimeSessionEpoch } = probe;
  return { provider:'codex', sessionId, threadId, turnId, runtimeSessionEpoch };
}

test('Codex steer binds the probe and native receipt to the running thread and turn', async t => {
  const p = await nativePage(t);
  const target = await steerTarget(p);
  const { turnId, runtimeSessionEpoch } = target;
  const input = { ...target, text: 'extra', steerId: 'live' };
  assert.equal(await p.send('steer_message', { ...input, steerId: 'stale', turnId: 'wrong' }), false);
  assert.equal(p.events('onSteerReceipt').at(-1).status, 'rejected');
  assert.equal(p.active().length, 1);
  assert.equal(await p.send('steer_message', input), true);
  await p.done();
  const folded = p.events('onSteerReceipt').filter(row => row.status === 'folded');
  assert.deepEqual(folded.map(row => [row.steerId, row.turnId, row.runtimeSessionEpoch]), [['live', turnId, runtimeSessionEpoch]]);
  const rows = p.events('updateMessages').at(-1);
  assert.equal(rows.filter(row => row.raw?.steerId === 'live' && row.raw.steered).length, 1);
  assert.equal(rows.some(row => row.raw?.steerId === 'stale'), false);
  assert.equal(await p.send('steer_message', input), false);
  assert.equal(p.active().length, 0);
});

test('Codex distinguishes a native RPC refusal from an ambiguous steer without ending the turn', async t => {
  const p = await nativePage(t);
  const target = await steerTarget(p);
  for (const steerId of ['uncertain', 'rpc-refused']) {
    assert.ok(await p.send('steer_message', { ...target, steerId, text:'extra' }));
    await waitFor('steer receipt', () => p.events('onSteerReceipt').some(row => row.steerId === steerId));
    assert.equal(p.active().length, 1);
  }
  await p.send('interrupt_session');
  await p.done();
  assert.deepEqual(p.events('onSteerReceipt').map(r => [r.steerId, r.status, r.reason]), [
    ['uncertain', 'undelivered', 'delivery_unknown'], ['rpc-refused', 'rejected', 'no_active_turn'],
  ]);
  assert.ok(!p.events('updateMessages').at(-1).some(row => row.steerId));
});

async function insertAndRead(p, fields) {
  const target = await steerTarget(p);
  const steerId = 'inserted';
  assert.ok(await p.send('steer_message', { ...target, steerId, ...fields }));
  await p.done();
  assert.equal(p.events('onSteerReceipt').at(-1).status, 'folded');
  const live = p.events('updateMessages').at(-1).filter(row => row.steerId === steerId);
  const dir = join(process.env.CODEX_HOME, 'demo-turns');
  const saved = JSON.parse(readFileSync(join(dir, readdirSync(dir)[0]), 'utf8')).saved;
  const input = saved.items.find(item => item.clientId === steerId).content;
  const { threadId } = target;
  assert.ok(await p.send('codex_release_thread', { threadId }));
  assert.ok(await p.send('codex_native_read_thread', { requestId:'cold', threadId }));
  const cold = p.events('onCodexNativeData').at(-1).rows.filter(row => row.steerId === steerId);
  assert.equal(live.length, 1);
  assert.equal(cold.length, 1);
  return { live:live[0], cold:cold[0], input };
}

for (const selected of [false, true]) test('Codex separates referenced files from steer text, selected=' + selected, async t => {
  const p = await nativePage(t);
  const file = join(p.cwd, 'one.js');
  writeFileSync(file, 'const sampleMarker = 1;\n// </ide-context> endMarker');
  await p.bridge._settingsStore.setAutoOpenFileEnabled('true');
  p.vscode.window.activeTextEditor = {
    document: { uri:{scheme:'file', fsPath:selected ? file : join(p.cwd, 'two.js')},
      getText: () => selected ? 'sampleMarker' : 'unrelatedSelection' },
    selection: { isEmpty:false, start:{line:0}, end:{line:0} },
  };
  const text = 'inspect @one.js\n\nReferenced file: "typed by user"';
  const { live, cold, input } = await insertAndRead(p, { text, fileTags:[{displayPath:'one.js', absolutePath:file}] });
  assert.ok(input.some(block => block.text?.includes('sampleMarker')));
  assert.ok(!input.some(block => block.text?.includes('unrelatedSelection')));
  for (const row of [live, cold]) {
    assert.equal(row.content, text);
    assert.deepEqual(row.raw.message.content, [{type:'text', text}]);
  }
});

test('Codex keeps an inserted image after cleanup and shows an attachment on cold read', async t => {
  const p = await nativePage(t);
  const data = readFileSync(new URL('../media/icon.png', import.meta.url), 'base64');
  const { live, cold, input } = await insertAndRead(p, {
    text:'', attachments:[{fileName:'fixture.png', mediaType:'image/png', data}],
  });
  assert.equal(input[0].type, 'localImage');
  assert.equal(existsSync(input[0].path), false);
  const [block] = live.raw.message.content;
  assert.equal(block.type, 'image');
  assert.equal(block.source.data === data, true);
  assert.equal(cold.raw.message.content[0].type, 'attachment');
  assert.ok(!JSON.stringify(cold).includes(input[0].path));
});
