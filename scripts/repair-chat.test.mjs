import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { loadHost } from './test/load-host.mjs';

test('a chat turn can request permission, receive a decision and stop without a failure bubble', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-chat-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { bridge, webview, writes, messages } = bridgeFixture(root);
  bridge._suppressTaskCompletionNotification = new Set();
  const { SessionHandler } = loadHost('src/bridge/handlers/SessionHandler.ts');
  const { PermissionHandler } = loadHost('src/bridge/handlers/PermissionHandler.ts');
  const { PermissionIpcService } = loadHost('src/bridge/services/PermissionIpcService.ts');
  const session = new SessionHandler({ callbacks: { sendToBridge: bridge._sendToBridge.bind(bridge) } });
  const ipc = new PermissionIpcService({ appendLine() {} }, id => {
    const request = bridge._sessions.request(id);
    if (request?.chat) return { webview: request.binding.webview, bindingId: request.binding.panelId };
  }, bridge.context.globalState, () => 30);
  bridge._permissionIpc = ipc;
  t.after(() => ipc.dispose());
  const { CLAUDE_PERMISSION_DIR: dir, CLAUDE_SESSION_ID: sessionId } = ipc.daemonEnvironment();
  const permissions = new PermissionHandler(ipc, () => assert.fail('unexpected plan'));
  await session.handle({ webview, event: 'send_message', content: JSON.stringify({ provider: 'claude', text: 'Test' }) });
  const [{ id, method }] = writes;
  assert.equal(method, 'claude.send');
  bridge._handleDaemonLine({ id, line: '[CONTENT_DELTA] "Hello"' });
  assert.ok(messages.some(message => message.type === 'content_delta' && message.content === 'Hello'));

  const request = join(dir, 'request-' + sessionId + '-read.json');
  const response = join(dir, 'response-' + sessionId + '-read.json');
  writeFileSync(request, JSON.stringify({ requestId: 'read', bridgeRequestId: id, timestamp: new Date().toISOString(), toolName: 'Read', inputs: { file_path: 'one.js' } }));
  ipc.scanToolPermissionRequestFiles();
  const shown = messages.find(message => message.name === 'showPermissionDialog');
  assert.ok(shown);
  const dialog = JSON.parse(shown.args[0]);
  const decide = dialogToken => permissions.handle({ webview, event: 'permission_decision',
    content: JSON.stringify({ channelId: dialog.channelId, dialogToken, allow: true }) });
  decide('stale');
  assert.equal(existsSync(response), false);
  decide(dialog.dialogToken);
  assert.deepEqual(JSON.parse(readFileSync(response, 'utf8')), { allow: true });
  assert.equal(existsSync(request), false);

  await session.handle({ webview, event: 'interrupt_session', content: '{}' });
  assert.equal(writes.at(-1).method, 'abort');
  assert.deepEqual(writes.at(-1).params.targetRequestIds, [id]);
  bridge._handleDaemonLine({ id, stderr: '[SEND_ERROR] Aborted' });
  bridge._handleDaemonLine({ id, done: true, success: false, cancelled: true });
  assert.equal(messages.some(message => message.type === 'send_error'), false);
});
