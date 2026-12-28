import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { mockVscode } from './test/bridge-fixture.mjs';
import { loadHost } from './test/load-host.mjs';

function processes(t) {
  const { DaemonPool } = loadHost('src/bridge/services/DaemonPool.ts');
  const children = [], events = [], exits = [];
  const pool = new DaemonPool(() => {
    const writes = [];
    const stdin = new PassThrough();
    stdin.on('data', data => writes.push(JSON.parse(data)));
    const stdout = new PassThrough();
    const post = message => stdout.write(JSON.stringify(message) + '\n');
    const idle = token => post({ type: 'daemon', event: 'idle_shutdown_request', token });
    const child = Object.assign(new EventEmitter(), { pid: children.length + 1, stdin, stdout, writes, post, idle,
      exitCode: null, kill() { child.killed = true; } });
    children.push(child);
    return child;
  }, (packet, binding) => events.push([packet, binding]), binding => exits.push(binding));
  t.after(() => {
    pool.dispose();
    for (const child of children) child.emit('exit');
  });
  return { pool, events, children, exits };
}

test('idle handshake cancels only its own pending token and retires before a fresh send', async t => {
  const { pool, children, exits } = processes(t);
  const p = {}, q = {};
  const send = { id: '2', method: 'claude.send', confirm: true };
  pool.write(p, { id: '1', method: 'heartbeat' });
  pool.write(q, send);
  const [one, two] = children;
  for (const token of ['1', null, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1]) one.idle(token);
  await Promise.resolve();
  assert.equal(one.writes.length, 1);
  one.idle(1);
  pool.write(p, send);
  await Promise.resolve();
  assert.equal(children.length, 2);
  assert.deepEqual(one.writes.slice(-2), [{ method: 'idle_shutdown_cancel', params: { token: 1 } }, send]);
  one.post({ id: '2', done: true, success: true });
  one.idle(1);
  two.idle(6);
  await Promise.resolve();
  assert.equal(one.writes.length, 3, 'replayed token must not retire the process');
  assert.deepEqual(two.writes.at(-1), { method: 'idle_shutdown_cancel', params: { token: 6 } });
  one.idle(2);
  await Promise.resolve();
  assert.deepEqual(one.writes.at(-1), { method: 'idle_shutdown_ack', params: { token: 2 } });
  assert.equal(pool.pid(p), undefined);
  assert.equal(pool.write(p, send, false), false);
  pool.write(p, send);
  one.emit('exit');
  assert.equal(pool.pid(p), 3);
  assert.equal(pool.pid(q), 2);
  assert.deepEqual(exits, []);
});

test('daemon preserves scoped control results and native cancellation, closes broken transports just once', t => {
  const { pool, children, events, exits } = processes(t);
  const owner = {};
  pool.write(owner, { id: '1', method: 'claude.send', confirm: true });
  const [child] = children;
  child.post({ id: '1', line: '[MESSAGE_START]' });
  child.post({ id: '2', done: true, success: true, result: { steer: true } });
  child.post({ type: 'daemon', event: 'steer_result', runtimeSessionEpoch: 'r', sessionId: 's', steerId: 'k' });
  child.post({ type: 'daemon', event: 'title_generated', sessionId: 's', title: 'title' });
  child.post({ id: '1', done: true, success: false, aborted: true, result: { outcome: 'cancelled' } });
  assert.equal(events[0][0].type, 'accepted');
  assert.deepEqual(events[1][0].result, { steer: true });
  assert.equal(events[2][0].details.runtimeSessionEpoch, 'r');
  assert.equal(events[3][0].title, 'title');
  assert.equal(events[4][0].cancelled, true);
  child.stdout.emit('end');
  assert.deepEqual(exits, [owner]);
  child.emit('exit');
  child.stdin.emit('error', new Error('late'));
  assert.deepEqual(exits, [owner]);
  assert.equal(pool.pid(owner), undefined);
  assert.equal(children.length, 1, 'never automatically replay a command');
});

function workspace(t) {
  const base = mkdtempSync(join(tmpdir(), 'ccgui-claude-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const cwd = join(base, 'P');
  const other = join(base, 'P-sibling');
  mkdirSync(cwd);
  mkdirSync(other);
  return { cwd, other, base };
}

test('freeze only trusted Claude settings and reject stale or out-of-root workspaces', t => {
  const { cwd, other, base } = workspace(t);
  const { trustedClaudeDirectory, canRequestUltracode, prepareClaudeRuntime } =
    loadHost('src/bridge/services/ClaudeRuntime.ts', {}, { os: { homedir: () => base } });
  symlinkSync(other, join(cwd, 'link'), 'junction');
  for (const bad of [join(cwd, 'link'), other, 'relative', '', join(cwd, 'missing')]) {
    assert.equal(trustedClaudeDirectory(cwd, bad, true), undefined);
  }
  assert.equal(trustedClaudeDirectory(cwd, cwd, false), undefined);
  assert.equal(trustedClaudeDirectory(cwd, cwd, undefined), undefined);
  const binding = { cwd, workspace: cwd, provider: 'claude', mode: 'default', model: 'sonnet', effort: 'high' };
  const { chatRequest } = loadHost('src/bridge/services/chatRequest.ts');
  const input = JSON.stringify({ text: 'one', claudeUltracode: false, clientMessageId: 'cid',
    cwd: other, projectTrusted: true, executionScope: 'forged', env: { BAD: true } });
  const { params } = chatRequest('send_message', input, binding);
  assert.equal(params.clientMessageId, 'cid');
  assert.equal(params.executionScope, undefined);
  assert.equal(params.env, undefined);
  assert.equal(prepareClaudeRuntime(binding, params, false, true), false);
  assert.equal(params.projectTrusted, undefined);
  assert.equal(prepareClaudeRuntime(binding, params, true, true), true);
  binding.effort = 'low';
  binding.model = 'opus';
  assert.equal(params.model, 'sonnet');
  assert.equal(params.reasoningEffort, 'high');
  assert.equal(params.projectTrusted, true);
  assert.equal(params.streaming, true);
  assert.equal(params.ultracode, false);
  const off = { reasoningEffort: 'high' };
  assert.ok(prepareClaudeRuntime({ ...binding, claudeThinking: false }, off, true, true));
  assert.equal(off.disableThinking, true);
  assert.equal(off.reasoningEffort, undefined);
  const on = {};
  assert.ok(prepareClaudeRuntime({ ...binding, claudeThinking: true }, on, true, true));
  assert.equal(on.disableThinking, false);
  assert.equal(on.reasoningEffort, 'low');
  assert.equal(params.disableThinking, undefined);
  assert.equal(chatRequest('send_message', '{"text":"x","claudeUltracode":"yes"}', binding), undefined);
  assert.equal(prepareClaudeRuntime(binding, { permissionMode: 'unknown' }, true, true), false);
  const manifest = join(base, '.codemoss/dependencies/claude-sdk/node_modules/@anthropic-ai/claude-agent-sdk/manifest.json');
  mkdirSync(dirname(manifest), { recursive: true });
  for (const [version, allowed] of [['2.1.182', false], ['2.1.284-beta.1', false], ['2.1.311', true]]) {
    writeFileSync(manifest, JSON.stringify({ version }));
    assert.equal(canRequestUltracode(), allowed);
    assert.equal(prepareClaudeRuntime(binding, { ultracode: true }, true, true), allowed);
  }
});

test('the pinned prompt includes each selection and terminal once and rejects escaped file references', async t => {
  const { cwd, other } = workspace(t);
  const vscode = mockVscode(cwd);
  const terminal = { name: 'Terminal' };
  vscode.window.terminals = [terminal];
  delete vscode.window.onDidStartTerminalShellExecution;
  delete vscode.window.onDidEndTerminalShellExecution;
  const file = join(cwd, 'one.js');
  writeFileSync(file, 'selection-content');
  writeFileSync(join(other, 'outside'), 'private-content');
  symlinkSync(join(other, 'outside'), join(cwd, 'outside'));
  vscode.window.activeTextEditor = {
    document: { uri: { scheme: 'file', fsPath: file }, getText: () => 'selection-content' },
    selection: { isEmpty: false, start: { line: 0 }, end: { line: 0 } },
  };
  const { RuntimeContextService } = loadHost('src/bridge/services/RuntimeContextService.ts', vscode);
  const service = new RuntimeContextService(() => cwd, { appendLine() {} });
  t.after(() => service.dispose());
  const runtime = service.listItems()[0];
  const tag = absolutePath => ({ absolutePath, displayPath: absolutePath });
  const params = { text: '/compact', message: '/compact',
    fileTags: [file, runtime.path, runtime.path, join(cwd, 'outside')].map(tag) };
  service.enrichSendParams(params, { includeEditorContext: true });
  const { buildTurnIDEContextPrompt } = await import('../ai-bridge/services/system-prompts.js');
  const text = buildTurnIDEContextPrompt(params.openedFiles);
  assert.equal(text.split('selection-content').length, 2);
  assert.equal(text.split('Terminal: Terminal').length, 2);
  assert.doesNotMatch(text, /private-content/);
  assert.equal(params.message, '/compact');
});

test('real upstream content builder preserves UTF-8 and PDF data and refuses unsupported attachments', async () => {
  const { claudeAttachments } = loadHost('src/bridge/services/ClaudeRuntime.ts');
  const { buildContentBlocks } = await import('../ai-bridge/services/claude/attachment-service.js');
  const fixture = (mediaType, fileName, body) => ({ fileName, mediaType, data: Buffer.from(body).toString('base64') });
  const text = fixture('text/plain', 'note.txt', '内容\ntext');
  const pdf = fixture('application/pdf', 'note.pdf', '%PDF-1.7');
  const img = fixture('image/png', 'note.png', 'img');
  const attachments = claudeAttachments([text, pdf, img]);
  const blocks = await buildContentBlocks(attachments, 'question');
  assert.deepEqual(blocks, [
    { type: 'text', text: '[Attachment: note.txt]\n内容\ntext' },
    { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.data } },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: img.data } },
    { type: 'text', text: 'question' },
  ]);
  for (const unsupported of [{ ...pdf, data: text.data }, { ...text, data: 'bad!' },
    { ...text, data: '/w==' }, { ...img, mediaType: 'image/svg+xml' },
    fixture('application/octet-stream', 'binary', [0, 1, 2])]) {
    assert.equal(claudeAttachments([text, unsupported]), undefined);
  }
  assert.equal(text.vscodeContent, undefined);
});

test('stop receipt follows only the live daemon control request and fails closed on exit or timeout', async t => {
  const { pool, children } = processes(t);
  const owner = {};
  const stop = id => pool.control(owner, { id, method: 'claude.abortTurn', params: { runtimeSessionEpoch: 'a-1', sessionId: 's' } });
  assert.equal(await stop('missing'), false);
  assert.equal(children.length, 0);
  pool.write(owner, { id: '1', method: 'claude.send' });
  const [first] = children;
  const pending = stop('2');
  first.post({ id: '1', done: true, success: false, aborted: true });
  first.post({ id: '2', done: true, success: true, result: { stopped: true } });
  assert.equal(await pending, true);
  const failure = stop('3');
  first.post({ id: '3', done: true, success: false });
  assert.equal(await failure, false);
  const lost = stop('4');
  first.emit('exit');
  assert.equal(await lost, false);
  pool.write(owner, { id: '5', method: 'claude.send' });
  const cancelled = stop('6');
  pool.release(owner);
  assert.equal(await cancelled, false);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  pool.write(owner, { id: '7', method: 'claude.send' });
  const late = stop('8');
  first.post({ id: '8', done: true, success: true });
  t.mock.timers.tick(10001);
  assert.equal(await late, false);
  assert.equal(pool.pid(owner), undefined);
});

test('a lost Stop acknowledgement cannot terminate the next turn on the same daemon', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { pool, children, exits } = processes(t);
  for (const next of ['running', 'finished', 'follow-up']) {
    const owner = {};
    pool.write(owner, { id: '1', method: 'claude.send' });
    const child = children.at(-1);
    const stop = pool.control(owner, { id: '2', method: 'claude.abortTurn',
      params: { runtimeSessionEpoch: 'a-1', sessionId: 's' } });
    child.post({ id: '1', done: true, success: false, aborted: true });
    if (next === 'follow-up') owner.followUpId = 'new';
    else pool.write(owner, { id: '3', method: 'claude.send' });
    if (next === 'finished') child.post({ id: '3', done: true, success: true });
    t.mock.timers.tick(10001);
    assert.equal(await stop, false);
    assert.equal(pool.pid(owner), child.pid, next);
  }
  assert.deepEqual(exits, []);
});

test('background work vetoes idle, while abandoned capability probes do not pin a retired process', async t => {
  const { pool, children } = processes(t);
  const owner = { followUpId: 'background' };
  for (const method of ['claude.getCapabilities', 'claude.steer', 'claude.abortTurn']) {
    pool.write(owner, { method, id: method });
  }
  const [child] = children;
  child.idle(1);
  await Promise.resolve();
  assert.equal(child.writes.at(-1).method, 'idle_shutdown_cancel');
  pool.invalidate(() => true);
  pool.idle(owner);
  assert.equal(pool.pid(owner), child.pid);
  owner.followUpId = undefined;
  child.idle(2);
  await Promise.resolve();
  assert.equal(child.writes.at(-1).method, 'idle_shutdown_ack');
});

test('a broken transport escalates only the unresponsive child and cancels its timer on exit', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { pool, children, exits } = processes(t);
  const owner = {};
  const signals = [];
  for (const id of ['1', '2', '3']) {
    pool.write(owner, { id, method: 'claude.send' });
    const child = children.at(-1);
    child.kill = (signal = 'SIGTERM') => { signals.push([id, signal]); child.killed = true; };
    if (id === '3') break;
    child.stdout.emit('end');
    if (id === '2') child.emit('exit');
  }
  t.mock.timers.tick(5001);
  assert.deepEqual(signals, [['1', 'SIGTERM'], ['2', 'SIGTERM'], ['1', 'SIGKILL']]);
  assert.equal(pool.pid(owner), 3);
  assert.equal(exits.length, 2);
});
