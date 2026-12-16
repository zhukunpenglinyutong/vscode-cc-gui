import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { mockVscode } from './test/bridge-fixture.mjs';
import { loadHost } from './test/load-host.mjs';

function panel(bridge) {
  const messages = [], titles = [];
  const raw = { postMessage: message => messages.push(message) };
  bridge.registerWebview(raw, undefined, title => titles.push(title));
  bridge.setWebview(raw);
  let epoch = 0, sequence = 0;
  const send = (event, payload = {}, from = epoch) => bridge.handleWebviewMessage({
    type: 'bridge', epoch: from, payload: event + ':' + JSON.stringify(payload), requestId: String(++sequence),
  }, raw);
  const ready = () => bridge.handleWebviewMessage({ type: 'bridge', epoch, payload: 'frontend_ready:' }, raw);
  const open = () => bridge.handleWebviewMessage({ type: 'page_open', epoch: ++epoch }, raw);
  const reload = async () => {
    await open();
    await ready();
  };
  const attach = data => send('send_message_with_attachments', {
    text: 'same', attachments: [{ fileName: 'a.png', mediaType: 'image/png', data }],
  });
  const callbacks = name => messages.filter(message => message.type === 'callback' && message.name === name);
  const dialogs = () => callbacks('showPermissionDialog').map(message => JSON.parse(message.args[0]));
  return { raw, send, attach, open, ready, reload, messages, titles, callbacks, dialogs };
}

async function harness(t) {
  const cwd = realpathSync(mkdtempSync(join(os.tmpdir(), 'ccgui-integration-')));
  const sandbox = { ...os, homedir: () => cwd, tmpdir: () => cwd };
  const vscode = { ...mockVscode(cwd), env: { language: 'en' } };
  const { BridgeServer } = loadHost('src/bridge.ts', vscode, { os: sandbox, 'node:os': sandbox });
  const state = new Map([['ccg.permission_dialog_timeout_seconds', 30]]);
  const globalState = {
    get: (key, fallback) => state.get(key) ?? fallback,
    update: async (key, value) => state.set(key, value),
  };
  const bridge = new BridgeServer({ extensionPath: cwd, globalState, subscriptions: [] });
  t.after(() => {
    bridge.dispose();
    rmSync(cwd, { recursive: true, force: true });
  });
  // Keep the production dispatcher, owner lookup, lifecycle and IPC. No CLI or external daemon.
  bridge._slashCommands.refresh = () => {};
  const writes = [];
  bridge._daemons.write = (_owner, packet) => {
    writes.push(structuredClone(packet));
    if (packet.confirm) bridge._handleDaemonLine({ id: packet.id, type: 'accepted' });
    return true;
  };
  const p = panel(bridge), q = panel(bridge);
  await p.reload();
  await q.reload();
  await p.attach('YQ==');
  assert.equal(writes[0]?.method, 'claude.sendWithAttachments');
  const id = writes[0].id;
  const ipc = bridge._permissionIpc;
  return { bridge, ipc, p, q, id, writes, ...requestPermission(ipc, p, id) };
}

function requestPermission(ipc, p, id) {
  const { CLAUDE_PERMISSION_DIR: dir, CLAUDE_SESSION_ID: sessionId } = ipc.daemonEnvironment();
  const requestId = 'read';
  const request = join(dir, 'request-' + sessionId + '-' + requestId + '.json');
  const response = join(dir, 'response-' + sessionId + '-' + requestId + '.json');
  writeFileSync(request, JSON.stringify({
    requestId, bridgeRequestId: id, toolName: 'Read', inputs: { file_path: 'one' }, timestamp: new Date().toISOString(),
  }));
  ipc.scanToolPermissionRequestFiles();
  const [dialog] = p.dialogs();
  assert.ok(dialog?.dialogToken);
  const decision = { channelId: requestId, dialogToken: dialog.dialogToken, allow: true };
  const read = () => JSON.parse(readFileSync(response, 'utf8'));
  return { decision, request, response, read, dialog };
}

test('Codex can start and stop while Claude waits, then only the live Claude page may approve once', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { bridge, p, q, id, writes, decision, request, response, read, dialog } = await harness(t);
  await q.send('create_new_session', { provider: 'codex', transitionToken: 'new' });
  await q.attach('Yg==');
  const qId = writes.at(-1).id;
  assert.equal(writes.at(-1).method, 'codex.send');
  assert.deepEqual(writes.map(packet => packet.params.attachments[0].data), ['YQ==', 'Yg==']);
  await q.send('interrupt_session', { targetRequestIds: [id] });
  assert.deepEqual(writes.at(-1).params.targetRequestIds, [qId]);
  bridge._handleDaemonLine({ id: qId, done: true, success: false, cancelled: true });
  assert.equal(bridge._sessions.request(id)?.binding.webview, p.raw);
  assert.equal(bridge._sessions.request(qId)?.binding.webview, undefined);
  await q.send('permission_decision', decision);
  assert.equal(existsSync(response), false, 'a decision from Q must never authorize P');
  assert.equal(dialog.deadlineMs, Date.now() + 30000);
  bridge.setWebview(p.raw);
  bridge.setWebview(q.raw);
  for (const previous of [1, 2]) {
    t.mock.timers.tick(5000);
    await p.reload();
    await p.ready();
    await p.send('permission_decision', decision, previous);
    assert.equal(existsSync(response), false);
    assert.equal(existsSync(request), true);
    assert.deepEqual(p.dialogs().at(-1), dialog);
  }
  assert.deepEqual(p.callbacks('showPermissionDialog').map(message => message.epoch), [1, 2, 3]);
  assert.equal(q.dialogs().length, 0);
  assert.deepEqual(writes.map(packet => packet.method), ['claude.sendWithAttachments', 'codex.send', 'abort']);
  await p.send('permission_decision', decision);
  assert.deepEqual(read(), { allow: true });
  assert.equal(existsSync(request), false);
  await p.send('permission_decision', { ...decision, allow: false });
  assert.deepEqual(read(), { allow: true });
  assert.equal(p.callbacks('forceClosePermissionDialog').length, 1);
  assert.equal(q.callbacks('forceClosePermissionDialog').length, 0);
  const before = q.messages.length;
  bridge._handleDaemonLine({ id, line: '[SESSION_ID] p' });
  bridge._handleDaemonLine({ id, line: '[CONTENT_DELTA] "approved"' });
  bridge._handleDaemonLine({ id, done: true, success: true });
  bridge._handleDaemonLine({ id, type: 'daemon', event: 'title_generated', sessionId: 'p', title: 'P' });
  assert.ok(p.messages.some(message => message.content === 'approved'));
  assert.equal(p.messages.filter(message => message.type === 'stream_end').length, 1);
  assert.deepEqual(p.titles, ['P']);
  assert.equal(q.messages.length, before);
});

test('closing an owner denies a pending dialog and discards late content, title and error for a reused native ID', async t => {
  const { bridge, ipc, p, q, id, writes, decision, read } = await harness(t);
  bridge._handleDaemonLine({ id, line: '[SESSION_ID] shared-id' });
  await q.send('create_new_session', { provider: 'codex', transitionToken: 'other' });
  await q.send('send_message', { text: 'Q', provider: 'codex' });
  const qId = writes.at(-1).id;
  bridge._handleDaemonLine({ id: qId, line: '[THREAD_ID] shared-id' });
  assert.equal(bridge._sessions.get(q.raw).sessionId, 'shared-id');
  assert.equal(bridge._sessions.get(p.raw).sessionId, 'shared-id');
  bridge.unregisterWebview(p.raw);
  assert.equal(ipc.pendingShows.size, 0);
  assert.equal(ipc.completed.size, 0);
  assert.equal(ipc.closes.size, 0);
  assert.equal(ipc.remembered.size, 0);
  assert.deepEqual(read(), { allow: false });
  assert.equal(bridge._sessions.request(id)?.binding.webview, undefined);
  assert.equal(bridge._sessions.request(qId)?.binding.webview, q.raw);
  const before = structuredClone([p.messages, q.messages, p.titles, q.titles]);
  await p.send('permission_decision', decision);
  bridge._handleDaemonLine({ id, line: '[CONTENT_DELTA] "stale"' });
  bridge._handleDaemonLine({ id, type: 'daemon', event: 'title_generated', sessionId: 'shared-id', title: 'stale' });
  bridge._handleDaemonLine({ id, stderr: '[SEND_ERROR] stale' });
  bridge._handleDaemonLine({ id, done: true, success: false });
  assert.deepEqual([p.messages, q.messages, p.titles, q.titles], before);
  assert.deepEqual(read(), { allow: false });
  bridge._handleDaemonLine({ id: qId, line: '[CONTENT_DELTA] "live"' });
  assert.equal(q.messages.at(-1).content, 'live');
});

test('stopping while approval is pending denies immediately even before the daemon sends done', async t => {
  const { bridge, id, p, ipc, read, decision } = await harness(t);
  await p.send('interrupt_session');
  assert.equal(ipc.pendingShows.size, 0);
  assert.deepEqual(read(), { allow: false });
  await p.send('permission_decision', decision);
  assert.deepEqual(read(), { allow: false });
  bridge._handleDaemonLine({ id, done: true, success: false, cancelled: true });
});

test('expiry during reload is denied and close replays only until acknowledged by the current owner', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { ipc, p, q, decision, read } = await harness(t);
  await p.open();
  t.mock.timers.tick(30000);
  ipc.scanToolPermissionRequestFiles();
  assert.deepEqual(read(), { allow: false });
  const functionName = 'forceClosePermissionDialog';
  const ack = { functionName, targetId: decision.channelId, dialogToken: decision.dialogToken };
  await q.send('dialog_delivery_ack', ack);
  await p.send('dialog_delivery_ack', ack, 1);
  await p.ready();
  assert.deepEqual(p.callbacks(functionName).map(message => message.epoch), [2]);
  assert.equal(q.callbacks(functionName).length, 0);
  assert.equal(p.dialogs().length, 1);
  await p.send('permission_decision', decision);
  assert.deepEqual(read(), { allow: false });
  await p.send('dialog_delivery_ack', ack);
  await p.reload();
  assert.equal(p.callbacks(functionName).length, 1);
  assert.equal(p.dialogs().length, 1);
});
