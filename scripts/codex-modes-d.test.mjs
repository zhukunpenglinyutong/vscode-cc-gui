import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadHost } from './test/load-host.mjs';
import { mockVscode } from './test/bridge-fixture.mjs';

function fixture(t, control = async () => ({ revision: 1, applied: false }), result = true) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-modes-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const vscode = mockVscode(cwd);
  vscode.workspace.isTrusted = true;
  const { CodexModes } = loadHost('src/bridge/services/CodexModes.ts', vscode);
  const { FileUndoService } = loadHost('src/bridge/services/FileUndoService.ts', vscode);
  const messages = [], calls = [];
  const webview = { postMessage: message => messages.push(message) };
  const binding = { page: { view: webview }, provider: 'codex', workspace: cwd, cwd,
    sessionId: 'native', status: 'Idle', mode: 'default' };
  const modes = new CodexModes(async (owner, method, params) => {
    calls.push({ owner, method, params });
    return control(params);
  }, async (owner, method, params) => {
    calls.push({ owner, method, params });
    return result;
  }, new FileUndoService(() => cwd));
  const send = (event, content) => modes.handle({ event, webview,
    content: typeof content === 'string' ? content : JSON.stringify(content) }, binding);
  const fire = (kind, payload, itemId) => modes.observe(binding, {
    kind, payload, threadId: 'native', turnId: 'turn', itemId, clientOperationId: 'operation',
  });
  const response = name => JSON.parse(messages.findLast(m => m.name === name).args[0]);
  return { modes, binding, send, fire, calls, cwd, messages, response, vscode };
}

test('legacy sandbox queries use the same default and preserve a saved workspace limit', async () => {
  const { SettingsHandler } = loadHost('src/bridge/handlers/SettingsHandler.ts');
  const state = new Map();
  const globalState = { get: key => state.get(key), update: async (key, value) => state.set(key, value) };
  const handler = new SettingsHandler({ extensionContext: { globalState } });
  const messages = [];
  const webview = { postMessage: message => messages.push(message) };
  const read = async () => {
    await handler.handle({ event: 'get_codex_sandbox_mode', content: '', webview });
    return JSON.parse(messages.at(-1).args[0]).sandboxMode;
  };
  assert.equal(await read(), 'danger-full-access');
  assert.equal(state.size, 0);
  await handler.handle({ event: 'set_codex_sandbox_mode', content: 'workspace-write', webview });
  assert.equal(await read(), 'workspace-write');
  state.set('ccg.codex_sandbox_mode', 'invalid');
  assert.equal(await read(), 'workspace-write');
});

test('settings are page scoped and a queued revision is not an effective native value', async t => {
  const { modes, binding, send, calls, response, fire } = fixture(t);
  const settings = { collaborationMode: 'plan', permissionMode: 'plan', sandboxSelection: 'workspace-write',
    approvalPreset: 'request', sandboxSource: 'user' };
  assert.equal(await send('codex_update_settings', { requestId: 'm1', settings }), true);
  assert.equal(calls[0].method, 'codex.updateSettings');
  assert.deepEqual(calls[0].params.settings, settings);
  assert.equal(modes.params(binding).permissionMode, 'plan');
  assert.equal(response('onCodexInteractionResponse').requestId, 'm1');
  assert.equal(response('onCodexInteractionResponse').applied, false);
  assert.equal(await send('set_codex_collaboration_mode', 'default'), true);
  assert.equal(await send('set_codex_approval_preset', 'sandboxed-auto'), true);
  assert.equal(await send('set_codex_sandbox_selection', { selection: 'read-only', source: 'user' }), true);
  assert.equal(modes.params(binding).sandboxSelection, 'read-only');
  assert.equal(modes.params(binding).approvalPreset, 'sandboxed-auto');
  assert.equal(modes.params(binding).collaborationMode, 'default');
  fire('thread/settings/updated', { sandboxPolicy: { type: 'readOnly' }, approvalPolicy: 'never',
    approvalsReviewer: 'auto_review', collaborationMode: { mode: 'default' } });
  modes.restore(binding);
  assert.equal(response('onCodexInteractionResponse').effective.sandbox, 'read-only');
  assert.equal(await send('set_codex_approval_preset', 'invalid'), false);
  assert.equal(await send('codex_update_settings', { settings: { cwd: '/unexpected', approvalPolicy: 'never' } }), false);
  assert.equal(calls.length, 4);
});

test('sandboxed-auto preserves read-only and refuses contradictory snapshots before dispatch', async t => {
  const { send, calls, modes, binding } = fixture(t);
  assert.ok(await send('set_codex_sandbox_selection', { selection: 'read-only' }));
  assert.ok(await send('set_codex_approval_preset', 'sandboxed-auto'));
  assert.equal(modes.params(binding).sandboxSelection, 'read-only');
  for (const approvalPreset of ['auto', 'sandboxed-auto']) {
    const settings = { approvalPreset, sandboxSelection: 'danger-full-access' };
    assert.equal(await send('codex_update_settings', { settings }), false);
    assert.equal(modes.params(binding), undefined);
  }
  assert.equal(calls.length, 2);
});

test('an unconfirmed access change blocks dependent operations and never updates another binding', async t => {
  let reject;
  const { modes, send, calls, binding, messages } = fixture(t, () => new Promise((_, fail) => { reject = fail; }));
  const settings = { permissionMode: 'bypassPermissions', approvalPreset: 'full-access', sandboxSelection: 'danger-full-access' };
  const pending = send('codex_update_settings', { settings, requestId: 'req' });
  assert.equal(modes.params(binding), undefined);
  await Promise.resolve();
  reject(new Error('sensitive error'));
  assert.equal(await pending, false);
  await modes.ready(binding);
  assert.equal(binding.mode, 'acceptEdits');
  assert.equal(modes.params(binding), undefined);
  assert.equal(modes.params({ ...binding }).permissionMode, 'acceptEdits');
  assert.equal(await send('codex_review', { requestId: 'review' }), false);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(JSON.stringify(messages), /sensitive error/);
});

test('an untrusted workspace cannot acquire the new Codex access default', t => {
  const { modes, binding, vscode } = fixture(t);
  vscode.workspace.isTrusted = false;
  assert.equal(modes.params(binding).permissionMode, 'default');
  assert.equal(modes.params(binding).sandboxSelection, 'workspace-write');
});

test('only the current authoritative plan can execute and controls settle on cancellation', async t => {
  const { fire, send, calls, response } = fixture(t, undefined, 'cancelled');
  const request = { requestId: 'p1', threadId: 'native', planText: 'Reviewed', planItemId: 'plan1' };
  const item = { id: 'plan1', threadId: 'native', turnId: 'turn', text: 'Reviewed' };
  fire('planUpdated', { item, authoritative: false }, item.id);
  assert.equal(await send('execute_codex_plan', request), false);
  fire('planUpdated', { item, authoritative: true }, item.id);
  assert.equal(await send('execute_codex_plan', { ...request, planText: 'forged' }), false);
  assert.equal(await send('execute_codex_plan', { ...request, threadId: 'other' }), false);
  assert.equal(calls.length, 0);
  for (const event of ['execute_codex_plan', 'codex_review', 'codex_compact']) {
    await send(event, request);
    const receipt = response('onCodexInteractionResponse');
    assert.equal(receipt.requestType, event);
    assert.equal(receipt.requestId, 'p1');
    assert.equal(receipt.outcome, 'cancelled');
  }
  assert.deepEqual(calls.map(c => c.method), ['codex.executePlan', 'codex.review', 'codex.compact']);
});

test('workspace diff reads staged, unstaged and untracked changes without accepting a page-supplied cwd', async t => {
  const { send, response, cwd } = fixture(t);
  assert.equal(await send('codex_read_workspace_diff', {}), false);
  assert.equal(response('onCodexWorkspaceDiff').repository, false);
  execFileSync('git', ['init', '-q'], { cwd });
  const file = join(cwd, 'original.txt');
  writeFileSync(file, 'before\n');
  execFileSync('git', ['add', 'original.txt'], { cwd });
  writeFileSync(file, 'after\n');
  writeFileSync(join(cwd, 'untracked.txt'), 'secret');
  assert.equal(await send('codex_read_workspace_diff', { cwd: '/invalid' }), true);
  const snapshot = response('onCodexWorkspaceDiff');
  assert.equal(snapshot.cwd, cwd);
  assert.equal(snapshot.sessionId, 'native');
  assert.match(snapshot.staged, /\+before/);
  assert.match(snapshot.unstaged, /\+after/);
  assert.deepEqual(snapshot.untracked, ['untracked.txt']);
  assert.doesNotMatch(JSON.stringify(snapshot), /secret/);
  assert.equal(readFileSync(file, 'utf8'), 'after\n');
});

test('only matching live edits can undo, preserving dirty and partial-batch conflicts', async t => {
  const { fire, send, cwd, messages, vscode, binding } = fixture(t);
  const files = ['one.txt', 'two.txt'].map(name => ({ filePath: join(cwd, name), status: 'M',
    operations: [{ toolUseId: 'file', oldString: 'old', newString: 'new' }] }));
  const item = { type: 'fileChange', id: 'file', changes: files.map(file => ({
    path: file.filePath, kind: { type: 'update' }, diff: '@@ -2 +2 @@\n-old\n+new\n',
  })) };
  for (const file of files) writeFileSync(file.filePath, 'mine\nold\n');
  fire('fileChangeUpdated', { item, authoritative: false }, item.id);
  for (const file of files) writeFileSync(file.filePath, 'mine\nnew\n');
  fire('fileChangeUpdated', { item: { ...item, status: 'completed' }, authoritative: true }, item.id);
  vscode.workspace.textDocuments.push({ uri: { scheme: 'file', fsPath: files[1].filePath }, isDirty: true });
  const scope = { provider: 'codex', sessionId: 'native', requestId: 'undo' };
  await send('undo_file_changes', { ...scope, ...files[0], sessionId: 'elsewhere' });
  assert.equal(readFileSync(files[0].filePath, 'utf8'), 'mine\nnew\n');
  binding.codexArchived = true;
  await send('undo_file_changes', { ...scope, ...files[0] });
  assert.equal(JSON.parse(messages.at(-1).content).status, 'conflict');
  assert.equal(readFileSync(files[0].filePath, 'utf8'), 'mine\nnew\n');
  binding.codexArchived = false;
  await send('undo_all_file_changes', { ...scope, files });
  const batch = JSON.parse(messages.findLast(m => m.type === 'undo_all_file_result').content);
  assert.equal(batch.success, false);
  assert.deepEqual(batch.results.map(r => r.status), ['success', 'conflict']);
  assert.equal(readFileSync(files[0].filePath, 'utf8'), 'mine\nold\n');
  assert.equal(readFileSync(files[1].filePath, 'utf8'), 'mine\nnew\n');
});

test('preview requires all concrete paths and diffs; failed or stale items never mint undo authority', async t => {
  const { fire, send, cwd, messages, vscode } = fixture(t);
  const { canReviewFileChange } = loadHost('src/bridge/services/CodexEdits.ts', vscode);
  const filePath = join(cwd, 'one.txt');
  const change = { path: filePath, kind: { type: 'update' }, diff: '@@ -1 +1 @@\n-old\n+new\n' };
  assert.equal(canReviewFileChange({ proposedChanges: [change] }), true);
  assert.equal(canReviewFileChange({ proposedChanges: [change, { ...change, diff: '' }] }), false);
  assert.equal(canReviewFileChange({ itemId: 'opaque' }), false);
  for (const cause of ['declined', 'changed', 'reset', 'unpaired']) {
    writeFileSync(filePath, 'old\n');
    const item = { id: cause, type: 'fileChange', changes: [change] };
    if (cause !== 'unpaired') fire('interactionRequested', {
      method: 'item/fileChange/requestApproval', params: { proposedChanges: item.changes },
    }, item.id);
    if (cause === 'changed') item.changes = [{ ...change, diff: '@@ -1 +1 @@\n-old\n+other\n' }];
    if (cause === 'reset') fire('runtimeReset', {});
    writeFileSync(filePath, 'new\n');
    fire('fileChangeUpdated', { item: { ...item, status: cause === 'declined' ? cause : 'completed' },
      authoritative: true }, item.id);
    await send('undo_file_changes', { requestId: cause, provider: 'codex', sessionId: 'native', filePath, status: 'M',
      operations: [{ toolUseId: cause, oldString: 'old', newString: 'new' }] });
    const result = JSON.parse(messages.findLast(m => m.type === 'undo_file_result').content);
    assert.equal(result.success, false);
    assert.equal(readFileSync(filePath, 'utf8'), 'new\n');
  }
});

test('settings failures never transfer across page changes and untrusted commands settle explicitly', async t => {
  let finish;
  const { modes, binding, send, messages, response, vscode, calls } = fixture(t,
    () => new Promise(resolve => { finish = resolve; }));
  vscode.workspace.isTrusted = false;
  assert.equal(await send('codex_compact', { requestId: 'compact', threadId: 'native' }), false);
  assert.equal(response('onCodexInteractionResponse').outcome, 'failed');
  assert.equal(calls.length, 0);
  vscode.workspace.isTrusted = true;
  const pending = send('set_codex_collaboration_mode', 'plan');
  const previous = messages.length;
  binding.page.view = { postMessage: msg => messages.push(msg) };
  finish({ revision: 1, applied: false });
  assert.equal(await pending, false);
  assert.equal(messages.length, previous);
  assert.equal(modes.params(binding), undefined);
});

test('native refusal blocks further commands until confirmed safe settings are queued', async t => {
  const { modes, binding, send, fire, calls } = fixture(t);
  assert.ok(await send('set_codex_collaboration_mode', 'plan'));
  fire('operationDone', { outcome: 'failed', error: 'Rejected sandbox policy' });
  assert.equal(modes.params(binding), undefined);
  assert.equal(await send('codex_review', { requestId: 'retry', threadId: 'native' }), false);
  assert.equal(calls.length, 1);
  assert.equal(await send('set_codex_approval_preset', 'invalid'), false);
  assert.equal(modes.params(binding), undefined);
  assert.ok(await send('set_codex_sandbox_selection', { selection: 'read-only', source: 'user' }));
  assert.equal(modes.params(binding).sandboxSelection, 'read-only');
});

test('a missing or non-string sandbox cannot widen the selection or reach the runtime', async t => {
  const { send, calls, response, binding, modes } = fixture(t);
  const select = selection => send('set_codex_sandbox_selection', { selection });
  assert.ok(await select('read-only'));
  for (const selection of [undefined, null, false, 1, ['danger-full-access'], { name: 'danger-full-access' }, 'unknown']) {
    assert.equal(await select(selection), false);
    const rejected = response('onCodexInteractionResponse');
    assert.ok(rejected.error);
    assert.equal(rejected.selection.sandboxSelection, 'read-only');
    assert.equal(modes.params(binding), undefined);
  }
  assert.equal(calls.length, 1);
  assert.ok(await select('workspace-write'));
  assert.equal(modes.params(binding).sandboxSelection, 'workspace-write');
});
