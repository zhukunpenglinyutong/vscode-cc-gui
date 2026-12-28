import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { delayedReply } from './test/delayed-reply.mjs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

export async function codexPage(bridge) {
  const page = openPage(bridge);
  await page.reload();
  assert.equal(await page.send('create_new_session', {provider:'codex',transitionToken:'choose'}), true);
  assert.equal(page.binding().provider, 'codex');
  return page;
}

function editorHost(t) {
  const { bridge, vscode, commands } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  vscode.env.language = 'zh-cn';
  const saved = new Map(), tabs = [], notices = [];
  bridge.context.workspaceState = { get: key => saved.get(key), update: async (key, value) => saved.set(key, value) };
  vscode.window.showWarningMessage = (text, ...actions) => new Promise(resolve => {
    notices.push({ text, actions, answer: resolve });
  });
  const subscribe = () => ({ dispose() {} });
  vscode.window.createWebviewPanel = (_, title) => {
    const page = openPage(bridge);
    const webview = Object.assign(page.binding().webview, {
      onDidReceiveMessage: subscribe, asWebviewUri: () => 'https://test.invalid', cspSource: 'https://test.invalid',
    });
    let dispose, closed = false;
    const tab = { ...page, revealed: false, close() { closed = true; dispose(); } };
    tabs.push(tab);
    return {
      title, onDidChangeViewState: subscribe,
      reveal() { tab.revealed = true; },
      onDidDispose(listener) { dispose = listener; return subscribe(); },
      get webview() {
        if (closed) throw new Error('Webview is disposed');
        return webview;
      },
    };
  };
  commands.get('ccGui.newSession')();
  return { bridge, tabs, notices, saved, newTab: commands.get('ccGui.newSession') };
}

async function runningEditor(t) {
  const host = editorHost(t);
  const [page] = host.tabs;
  await page.reload();
  assert.ok(await page.send('create_new_session', { provider: 'codex', transitionToken: 'choose' }));
  assert.ok(await page.send('send_message', { text: 'saved before close' }));
  await waitFor('persisted turn', () => !page.active().length);
  assert.ok(await page.send('send_message', { text: 'hold unfinished' }));
  await waitFor('partial reply', () => JSON.stringify(page.messages).includes('等待停止'));
  return { ...host, page, owner: page.binding() };
}

test('closing a running editor releases its writer so history can continue in another tab', async t => {
  const { page, owner, bridge, notices, tabs } = await runningEditor(t);
  const other = await codexPage(bridge);
  assert.ok(await other.send('load_history_data', 'codex'));
  assert.ok(await other.send('load_session', { sessionId: owner.sessionId, provider: 'codex', transitionToken: 'read' }));
  const selection = other.binding().supplierId;
  assert.equal(await other.send('send_message', { text: 'blocked' }), false);
  assert.equal(other.binding().supplierId, selection);
  assert.equal(other.messages.findLast(m => m.type === 'bridge_result').code, 'codex_other_writer');
  assert.equal(other.messages.some(m => m.name === 'addToast'), false);
  assert.equal(await page.send('send_message', { text: 'too soon' }), false);
  assert.equal(page.messages.findLast(m => m.type === 'bridge_result').code, 'codex_busy');
  const request = page.active()[0];
  page.close();
  assert.equal(page.binding(), undefined);
  assert.equal(bridge._daemons.pid(owner), undefined);
  assert.deepEqual(bridge._sessions.ids(owner), []);
  notices[0].answer(undefined);
  assert.ok(await other.send('send_message', { text: '继续' }));
  bridge._codex.packet(owner, { id: request, done: true, success: false });
  await waitFor('resumed turn', () => !other.active().length);
  assert.equal(other.binding().sessionId, owner.sessionId);
  assert.match(JSON.stringify(other.messages.findLast(m => m.name === 'updateMessages')), /继续/);
  assert.equal(tabs.length, 1);
});

test('reopen restores just the bookmarked Codex history without replaying an interrupted turn', async t => {
  const { page, owner, notices, tabs } = await runningEditor(t);
  assert.ok(await page.send('set_load_history_on_startup', { loadHistoryOnStartup: false }));
  page.close();
  const [notice] = notices;
  assert.match(notice.text, /Codex/);
  assert.doesNotMatch(notice.text, /hold unfinished|saved before close/);
  assert.deepEqual(notice.actions, ['重新打开会话']);
  notice.answer(notice.actions[0]);
  await waitFor('replacement tab', () => tabs.length === 2);
  const reopened = tabs[1];
  await reopened.reload();
  assert.equal(JSON.parse(reopened.messages.findLast(m => m.name === 'updateStartupHistoryLoadState').args[0]).status, 'loading');
  await waitFor('same history', () => reopened.binding().sessionId === owner.sessionId);
  assert.match(JSON.stringify(reopened.messages.findLast(m => m.name === 'updateMessages')), /saved before close/);
  assert.deepEqual(reopened.active(), []);
  assert.ok(await reopened.send('send_message', { text: '继续' }));
  await waitFor('done', () => !reopened.active().length);
  reopened.close();
  assert.equal(notices.length, 1, 'idle close is silent');
});

test('an early continuation cannot cancel an explicit reopen or start a fresh thread', async t => {
  const { page, owner, bridge, notices, tabs } = await runningEditor(t);
  page.close();
  notices[0].answer(notices[0].actions[0]);
  await waitFor('new editor', () => tabs.length === 2);
  const next = tabs[1];
  const history = bridge._historyService;
  const read = history.readCodexPreview.bind(history);
  let fail;
  history.readCodexPreview = () => new Promise(resolve => { fail = resolve; });
  await next.reload();
  assert.equal(await next.send('send_message', { text: 'too soon' }), false);
  assert.equal(next.messages.findLast(m => m.type === 'bridge_result').code, 'history_not_ready');
  fail(undefined);
  await waitFor('retryable error', () => !next.binding().cancelTransition);
  assert.equal(await next.send('send_message', { text: 'still too soon' }), false);
  assert.equal(next.binding().resumeId, owner.sessionId);
  assert.equal(next.binding().sessionId, '');
  assert.equal(bridge._daemons.pid(next.binding()), undefined);
  history.readCodexPreview = read;
  assert.ok(await next.send('load_restored_history'));
  assert.equal(next.binding().sessionId, owner.sessionId);
  assert.deepEqual(next.active(), []);
});

test('a delayed reopen cannot follow a replaced bookmark into a different conversation', async t => {
  const { page, owner, notices, saved, tabs } = await runningEditor(t);
  page.close();
  const key = 'ccg.resume.' + owner.panelId;
  saved.set(key, { ...saved.get(key), id: 'codex-demo' });
  notices[0].answer(notices[0].actions[0]);
  await waitFor('recovery warning', () => notices.length === 2);
  assert.equal(notices[1].actions.length, 0);
  assert.equal(tabs.length, 1);
});

test('a delayed reopen reveals an existing editor without replacing its active turn', async t => {
  const { page, owner, notices, tabs, newTab } = await runningEditor(t);
  page.close();
  newTab();
  const next = tabs[1];
  await next.reload();
  assert.ok(await next.send('create_new_session', { provider: 'codex', transitionToken: 'choose' }));
  assert.ok(await next.send('load_history_data', 'codex'));
  assert.ok(await next.send('load_session', { sessionId: owner.sessionId, provider: 'codex', transitionToken: 'read' }));
  assert.ok(await next.send('send_message', { text: 'hold resumed' }));
  const [turn] = next.active();
  notices[0].answer(notices[0].actions[0]);
  await waitFor('existing tab', () => next.revealed);
  assert.equal(tabs.length, 2);
  assert.deepEqual(next.active(), [turn]);
  assert.ok(await next.send('codex_abort_turn'));
});

test('native turn survives reload, rejects a second writer, stops only its turn and resumes', async t => {
  const { bridge, vscode, children } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  assert.equal(await p.send('codex_preconnect'), true);
  assert.equal(await p.send('send_message', { text: 'hold', model:'gpt-5.4', clientMessageId:'c1' }), true);
  await waitFor('partial output', () => JSON.stringify(p.messages).includes('等待停止'));
  const id = p.binding().sessionId;
  assert.ok(id);
  const q = await codexPage(bridge);
  q.binding().sessionId = id;
  assert.equal(await q.send('send_message', {text:'wrong writer'}), false);
  assert.equal(q.messages.findLast(m => m.type === 'bridge_result').code, 'codex_other_writer');
  assert.equal(await p.send('codex_release_thread'), false);
  assert.equal(await p.send('create_new_session', {provider:'claude'}), false);
  assert.equal(children.length,1);
  const old = p.active()[0];
  await p.reload();
  assert.equal(p.active()[0], old);
  assert.equal(await p.send('codex_abort_turn'), true);
  await waitFor('stop', () => !p.active().length);
  assert.equal(p.messages.findLast(m => m.name === 'onStreamEnd').args[1], old);
  assert.deepEqual(p.messages.findLast(m => m.name === 'showLoading').args, [false, old]);
  assert.equal(await p.send('send_message', {text:'duplicate', clientMessageId:'c1'}), false);
  assert.equal(await p.send('send_message', {text:'hello'}), true);
  await waitFor('done', () => !p.active().length);
  assert.equal(p.binding().sessionId,id);
  assert.match(JSON.stringify(p.messages), /离线回复/);
  assert.doesNotMatch(JSON.stringify(q.messages), /离线回复/);
  assert.equal(await p.send('codex_release_thread'), true);
  assert.equal(await q.send('send_message', {text:'resumed'}), true);
  await waitFor('resumed', () => !q.active().length);
  assert.equal(q.binding().sessionId,id);
  assert.match(JSON.stringify(q.messages), /离线回复/);
});

test('stale generations, wrong channels and delayed terminals cannot end a later Codex turn or move to Claude', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const other = openPage(bridge);
  await other.reload();
  assert.ok(await other.send('send_message', {text:'hold'}));
  assert.ok(await p.send('send_message', {text:'hold'}));
  const owner = p.binding();
  const native = bridge._codex;
  const state = native.runtimes.get(owner);
  const previous = p.active()[0];
  assert.ok(await p.send('interrupt_session'));
  await waitFor('stop', () => !p.active().length);
  assert.ok(await p.send('send_message', {text:'hold'}));
  const event = {provider:'codex', kind:'operationDone', channelId:owner.panelId, sessionEpoch:state.epoch,
    runtimeGeneration:state.generation, threadId:owner.sessionId, clientOperationId:state.active.operationId,
    turnId:state.active.turnId, payload:{outcome:'completed'}};
  const n = p.messages.filter(m=>m.name === 'onCodexRuntimeEvent').length;
  for (const extra of [{sessionEpoch:'other'}, {runtimeGeneration:state.generation-1}, {channelId:'wrong'},
    {threadId:'other'}, {turnId:'stale'}, {clientOperationId:'previous'}]) {
    native.packet(owner,{event:'codex_event',details:{...event,...extra}});
  }
  native.packet(owner,{id:previous,done:true,success:true});
  assert.equal(p.messages.filter(m=>m.name === 'onCodexRuntimeEvent').length,n);
  assert.equal(await native.abort(owner,previous),false);
  assert.equal(p.active().length,1);
  assert.equal(other.active().length,1);
  assert.ok(await p.send('codex_abort_turn'));
  assert.ok(await other.send('interrupt_session'));
});

test('Stop during the Codex probe cancels locally before an attachment can reach the daemon', async t => {
  const { bridge, vscode, children } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = await codexPage(bridge);
  const owner = page.binding();
  const runtime = bridge._codex;
  owner.sessionId = 'held-thread';
  const delayed = delayedReply();
  runtime.state(owner).probe = delayed.promise;
  const before = page.messages.length;
  const pending = page.chat('preserve', 'gpt-5.4', 'YQ==');
  await waitFor('reserved turn', () => page.active().length === 1);
  const stop = page.send('codex_abort_turn');
  assert.deepEqual(page.active(), []);
  delayed.resolve({ status: 'ready', command: ['codex'] });
  assert.equal(await stop, true);
  assert.equal(await pending, false);
  assert.equal(page.messages.findLast(m => m.type === 'bridge_result' && !m.success).code, 'send_cancelled');
  assert.equal(children.length, 0);
  assert.deepEqual(page.active(), []);
  assert.equal(runtime.ownedElsewhere({}, owner.sessionId), false);
  assert.deepEqual(page.messages.findLast(m => m.name === 'showLoading').args, [false, '0']);
  assert.equal(page.messages.slice(before).some(m => m.name === 'updateMessages'), false);
});

test('an interrupt waiting for a CLI probe cannot reach a reused Codex runtime', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = await codexPage(bridge);
  const owner = page.binding();
  const runtime = bridge._codex;
  const state = runtime.state(owner);
  const ready = Promise.resolve({ status: 'ready', command: ['codex'] });
  state.probe = ready;
  const writes = [];
  bridge._daemons.write = (binding, packet) => {
    writes.push(packet.method);
    if (packet.method === 'codex.abortTurn') {
      runtime.packet(binding, { id: packet.id, done: true, success: true, result: { stopped: true } });
    }
    return true;
  };
  const first = page.send('send_message', { text: 'one' });
  await waitFor('initial write', () => writes.length > 0);
  const [old] = page.active();
  const delayed = delayedReply();
  state.probe = delayed.promise;
  const stop = page.send('codex_abort_turn');
  runtime.packet(owner, { id: old, done: true, cancelled: true });
  assert.equal(await first, false);
  state.probe = ready;
  const retry = page.send('send_message', { text: 'two' });
  await waitFor('next write', () => writes.length > 1);
  const [next] = page.active();
  delayed.resolve(await ready);
  assert.equal(await stop, false);
  assert.deepEqual(writes, ['codex.send', 'codex.send']);
  assert.deepEqual(page.active(), [next]);
  runtime.packet(owner, { id: next, done: true, cancelled: true });
  assert.equal(await retry, false);
});

test('CLI probe failures report only the cause and release the thread for a manual retry', async t => {
  const { bridge, vscode, children, env } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const q = await codexPage(bridge);
  const thread = 'codex-demo';
  p.binding().sessionId = thread;
  const prompt = { text: 'keep this draft', clientMessageId: 'retry-after-probe' };
  const cli = readFileSync(env.CODEX_BIN);
  for (const [version, error, language = 'en'] of [
    ['codex-cli 0.142.3', /0\.142\.3.*0\.146\.0.*路径/, 'zh-cn'],
    ['unrecognized', /Cannot start Codex CLI/], [null, /Codex CLI not found/],
  ]) {
    vscode.env.language = language;
    if (version) writeFileSync(env.CODEX_BIN, '#!/bin/sh\necho ' + version + '\n');
    else process.env.CODEX_BIN = env.CODEX_BIN + '-missing';
    const before = p.messages.length;
    const [catalog, sent] = await Promise.all([
      p.send('codex_native_list_models', { requestId: 'models' }),
      p.send('send_message', prompt),
    ]);
    assert.equal(catalog, true);
    assert.equal(sent, false);
    const messages = p.messages.slice(before);
    const warnings = messages.filter(m => m.name === 'addToast');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].args[0], error);
    assert.equal(messages.find(m => m.type === 'bridge_result' && !m.success).code, 'codex_cli_unavailable');
    assert.equal(messages.some(m => m.name === 'updateMessages'), false);
    assert.equal(p.binding().sessionId, thread);
    assert.equal(p.binding().status, 'Idle');
    assert.deepEqual(p.active(), []);
    assert.equal(bridge._codex.ownedElsewhere(q.binding(), thread), false);
    assert.equal(children.length, 0);
  }
  process.env.CODEX_BIN = env.CODEX_BIN;
  writeFileSync(env.CODEX_BIN, cli);
  assert.ok(await p.send('send_message', prompt));
  await waitFor('manual retry', () => !p.active().length);
  assert.equal(children.length, 1);
  assert.equal(p.binding().sessionId, thread);
  assert.equal(bridge._codex.ownedElsewhere(q.binding(), thread), true);
});

test('lost native process keeps an unacknowledged prompt available without replaying it', async t => {
  const {bridge,vscode,children} = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const send = p.send('send_message',{text:'hold',clientMessageId:'unique'});
  await waitFor('child',()=>children.length === 1);
  children[0].kill('SIGKILL');
  assert.equal(await send,false);
  assert.equal(p.messages.findLast(m => m.type === 'bridge_result').code, 'codex_unconfirmed');
  assert.match(p.messages.findLast(m => m.name === 'addToast').args[0], /did not confirm completion/);
  await p.reload();
  assert.equal(p.active().length,0);
  assert.equal(children.length,1);
  assert.equal(await p.send('send_message',{text:'hello',clientMessageId:'unique'}),true);
  await waitFor('retry',()=>!p.active().length);
  assert.equal(children.length,2);
});

test('Codex native input includes workspace references and selection once, omitting foreign data', async t => {
  const { bridge, vscode, root } = activatePreview(t, process.env.CCGUI_PACKAGED);
  const { join } = await import('node:path');
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const outside = join(root, 'Q', 'foreign.js');
  writeFileSync(outside, 'FOREIGN_CONTEXT');
  const fileTags = [{ absolutePath: join(root, 'P', 'one.js'), displayPath: 'one.js' },
    { absolutePath: outside, displayPath: 'foreign.js' }];
  await bridge._settingsStore.setAutoOpenFileEnabled('true');
  vscode.window.activeTextEditor = {
    document: { uri: { scheme: 'file', fsPath: join(root, 'P', 'two.js') }, getText: () => 'SELECTION_MARKER' },
    selection: { isEmpty: false, start: { line: 0 }, end: { line: 0 } },
  };
  assert.ok(await p.send('send_message', { text: 'verify-context', fileTags,
    additionalContext: { ide_context: { value: 'FOREIGN_CONTEXT' } } }));
  await waitFor('native context check', () => p.active().length === 0);
  const rows = JSON.parse(p.messages.findLast(m => m.name === 'updateMessages').args[0]);
  assert.ok(rows.some(row => row.content === 'context verified'));
  assert.equal(rows[0].content, 'verify-context');
  assert.doesNotMatch(JSON.stringify(p.messages), /FOREIGN_CONTEXT|SELECTION_MARKER/);
});

test('native settings and terminal diagnostics never forward private config and raw errors', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  assert.ok(await p.send('send_message', { text: 'hold' }));
  const binding = p.binding();
  const state = bridge._codex.runtimes.get(binding);
  await waitFor('active turn', () => state.active.turnId);
  for (const kind of ['thread/settings/updated', 'operationDone']) {
    bridge._codex.packet(binding, { event: 'codex_event', details: {
      provider: 'codex', channelId: binding.panelId, sessionEpoch: state.epoch, runtimeGeneration: state.generation,
      clientOperationId: state.active.operationId, threadId: binding.sessionId, turnId: state.active.turnId, kind,
      payload: { collaborationMode: { mode: 'plan', settings: { developer_instructions: 'private-marker' } },
        outcome: 'failed', error: 'private-marker' },
    } });
  }
  assert.doesNotMatch(JSON.stringify(p.messages), /private-marker/);
  assert.ok(await p.send('codex_abort_turn'));
});

for (const event of ['codex_review', 'codex_compact']) {
  test(event + ' reports cancellation without waiting for the CLI probe', async t => {
    const { bridge, vscode, children } = activatePreview(t, process.env.CCGUI_PACKAGED);
    vscode.workspace.isTrusted = true;
    const p = await codexPage(bridge);
    const owner = p.binding();
    owner.sessionId = 'held-thread';
    const delayed = delayedReply();
    bridge._codex.state(owner).probe = delayed.promise;
    const pending = p.send(event, { requestId: 'probe123', threadId: owner.sessionId });
    await waitFor('turn', () => p.active().length > 0);
    const stopped = await p.send('codex_abort_turn');
    const replies = () => p.messages.filter(m => m.name === 'onCodexInteractionResponse')
      .map(m => JSON.parse(m.args[0])).filter(r => r.requestId === 'probe123');
    await waitFor('cancellation receipt', () => replies().length > 0);
    assert.equal(stopped, true);
    assert.deepEqual(p.active(), []);
    assert.equal(bridge._codex.ownedElsewhere({}, owner.sessionId), false);
    delayed.resolve({ status: 'ready', command: ['codex'] });
    await pending;
    assert.equal(children.length, 0);
    assert.deepEqual(replies().map(r => r.outcome), ['cancelled']);
  });
}

test('a failed start with no child must release a newly reserved Codex writer', async t => {
  const { bridge, vscode, children } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const q = await codexPage(bridge);
  p.binding().sessionId = q.binding().sessionId = 'held-thread';
  const start = bridge._daemons.start;
  try {
    bridge._daemons.start = () => undefined;
    assert.equal(await p.send('send_message', { text: 'test' }), false);
    assert.deepEqual(p.active(), []);
    assert.equal(children.length, 0);
  } finally {
    bridge._daemons.start = start;
  }
  const occupied = bridge._codex.ownedElsewhere(q.binding(), 'held-thread');
  const ok = await q.send('send_message', { text: 'other' });
  const code = q.messages.findLast(m => m.type === 'bridge_result').code;
  assert.deepEqual({ occupied, ok, code }, { occupied: false, ok: true, code: 'accepted' });
});

test('a local write refusal keeps the original preconnected Codex writer', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const q = await codexPage(bridge);
  p.binding().sessionId = q.binding().sessionId = 'existing-thread';
  assert.equal(await p.send('codex_preconnect'), true);
  const refusal = t.mock.method(bridge._daemons, 'write', () => false);
  assert.equal(await p.send('send_message', { text: 'test' }), false);
  refusal.mock.restore();
  assert.deepEqual(p.active(), []);
  assert.equal(await q.send('send_message', { text: 'blocked' }), false);
  assert.equal(q.messages.findLast(m => m.type === 'bridge_result').code, 'codex_other_writer');
});
