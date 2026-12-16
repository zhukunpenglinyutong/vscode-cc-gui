import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { loadHost } from './test/load-host.mjs';

test('a chat turn can request permission, receive a decision and stop without a failure bubble', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-chat-')));
  const previous = { ...process.env };
  t.after(() => {
    for (const key of ['CLAUDE_PERMISSION_DIR', 'CLAUDE_SESSION_ID']) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    rmSync(root, { recursive: true, force: true });
  });
  process.env.CLAUDE_PERMISSION_DIR = root;
  process.env.CLAUDE_SESSION_ID = 'test';
  const { bridge, webview, writes, messages } = bridgeFixture(root);
  bridge._suppressTaskCompletionNotification = new Set();
  const { SessionHandler } = loadHost('src/bridge/handlers/SessionHandler.ts');
  const { PermissionHandler } = loadHost('src/bridge/handlers/PermissionHandler.ts');
  const { PermissionIpcService } = loadHost('src/bridge/services/PermissionIpcService.ts');
  const session = new SessionHandler({ callbacks: { sendToBridge: bridge._sendToBridge.bind(bridge) } });
  const ipc = new PermissionIpcService({ appendLine() {} }, () => webview);
  const permissions = new PermissionHandler(ipc);
  session.handle({ webview, event: 'send_message', content: JSON.stringify({ provider: 'claude', text: 'Test' }) });
  const [{ id, method }] = writes;
  assert.equal(method, 'claude.send');
  bridge._handleDaemonLine({ id, line: '[CONTENT_DELTA] "Hello"' });
  assert.ok(messages.some(message => message.type === 'content_delta' && message.content === 'Hello'));

  const request = join(root, 'request-test-read.json');
  const response = join(root, 'response-test-read.json');
  writeFileSync(request, JSON.stringify({ requestId: 'read', toolName: 'Read', inputs: { file_path: 'one.js' } }));
  ipc.scanToolPermissionRequestFiles(root);
  assert.ok(messages.some(message => message.content?.includes('showPermissionDialog')));
  const dialog = JSON.parse(ipc.pendingShows.get('permission:read').payloadJson);
  const decide = dialogToken => permissions.handle({ webview, event: 'permission_decision',
    content: JSON.stringify({ channelId: dialog.channelId, dialogToken, allow: true }) });
  decide('stale');
  assert.equal(existsSync(response), false);
  decide(dialog.dialogToken);
  assert.deepEqual(JSON.parse(readFileSync(response, 'utf8')), { allow: true });
  assert.equal(existsSync(request), false);

  session.handle({ webview, event: 'interrupt_session', content: '{}' });
  assert.equal(writes.at(-1).method, 'abort');
  assert.deepEqual(writes.at(-1).params.targetRequestIds, [id]);
  bridge._handleDaemonLine({ id, stderr: '[SEND_ERROR] Aborted' });
  assert.equal(messages.some(message => message.type === 'send_error'), false);
});
