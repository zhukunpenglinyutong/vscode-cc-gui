import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { sessionProfile } from './test/session-profile.mjs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';
import { loadHost } from './test/load-host.mjs';

async function launch(t) {
  const { root, env } = sessionProfile({ preview: true });
  const cwd = join(root, 'P');
  const ipc = join(env.TMPDIR, 'test-ipc');
  mkdirSync(ipc, { mode: 0o700 });
  for (const dir of [cwd, ipc, env.HOME, env.USERPROFILE, env.CLAUDE_CONFIG_DIR, env.CODEX_HOME]) {
    assert.ok(realpathSync(dir).startsWith(root + sep));
  }
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  const entry = fileURLToPath(new URL('../ai-bridge/daemon.js', import.meta.url));
  const namespace = randomUUID();
  const child = spawn(process.execPath, [entry], {
    cwd, timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...env, CLAUDE_PERMISSION_DIR: ipc, CLAUDE_SESSION_ID: namespace },
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.stdin.end();
    await closed;
    rmSync(root, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const until = async (matches) => {
    const events = [];
    while (true) {
      const { done, value } = await lines.next();
      assert.equal(done, false, 'daemon exited unexpectedly');
      if (!value.startsWith('{')) continue;
      const event = JSON.parse(value);
      events.push(event);
      if (matches(event)) return events;
    }
  };
  await until(event => event.event === 'ready');
  const send = (id, method, params) => child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  return { env, send, until, done: id => until(event => event.id === id && event.done) };
}

const text = events => events.filter(event => event.line?.startsWith('[CONTENT_DELTA] '))
  .map(event => JSON.parse(event.line.slice('[CONTENT_DELTA] '.length))).join('');

test('offline profile supports reply, hold, native cancellation and retry for Claude', async t => {
  const daemon = await launch(t);
  const { getSdkStatus } = loadHost('src/setupWizardHelpers.ts');
  const runtimeSessionEpoch = 'preview-1';
  const ask = (id, message, sessionId) => daemon.send(id, 'claude.send', {
    message, sessionId, streaming: true, runtimeSessionEpoch,
  });
  ask('a', 'hello');
  const first = await daemon.done('a');
  assert.match(text(first), /Claude 离线回复/);
  const sessionId = first.find(event => event.line?.startsWith('[SESSION_ID] '))?.line.slice('[SESSION_ID] '.length);
  assert.ok(sessionId);
  assert.equal(getSdkStatus('claude-sdk', daemon.env.HOME).installed, true);
  ask('b', 'hold', sessionId);
  const held = await daemon.until(event => event.id === 'b' && (event.done || event.line?.includes('等待停止')));
  assert.match(text(held), /等待停止/);
  daemon.send('abort', 'claude.abortTurn', { sessionId, runtimeSessionEpoch });
  const waiting = new Set(['b', 'abort']);
  const stopped = await daemon.until(event => event.done && waiting.delete(event.id) && !waiting.size);
  assert.equal(stopped.find(event => event.id === 'b' && event.done)?.aborted, true);
  assert.equal(stopped.find(event => event.id === 'abort' && event.done)?.result?.stopped, true);
  ask('c', 'retry', sessionId);
  assert.match(text(await daemon.done('c')), /离线回复/);
});

test('the two-provider preview rejects Grok before switching sessions or launching a process', async t => {
  const { bridge, vscode, children } = activatePreview(t);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const initial = page.binding();
  assert.equal(await page.send('create_new_session', { provider: 'grok' }), false);
  for (const text of ['hello', 'hold', 'retry']) {
    assert.equal(await page.send('send_message', { provider: 'grok', text }), false);
  }
  assert.equal(await page.send('interrupt_session', { provider: 'grok' }), false);
  assert.equal(page.binding(), initial);
  assert.equal(page.binding().provider, 'claude');
  assert.deepEqual(page.active(), []);
  assert.equal(children.length, 0);
});

test('offline Claude uses real request files for permission, question and plan callbacks', async t => {
  const { bridge, vscode } = activatePreview(t);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const ipc = bridge._permissionIpc;
  const scopes = new Set();
  for (const [message, tool, event, reply, expected] of [
    ['approve', 'Bash', 'permission_decision', { allow: true }, /已允许/],
    ['approve ask', 'AskUserQuestion', 'ask_user_question_response', { answers: { '请选择颜色': '蓝' } }, /已回答/],
    ['approve', 'Bash', 'permission_decision', { allow: false }, /已拒绝/],
    ['approve ask', 'AskUserQuestion', 'ask_user_question_response', { answers: {} }, /已拒绝/],
    ['approve plan', 'ExitPlanMode', 'plan_approval_response', { approved: false }, /计划已拒绝/],
    ['approve plan', 'ExitPlanMode', 'plan_approval_response', { approved: true }, /计划已批准/],
  ]) {
    assert.equal(await page.send('send_message', { text: message }), true);
    await waitFor(tool, () => ipc.pendingShows.size === 1);
    const [pending] = ipc.pendingShows.values();
    const { requestId, requestPath, responsePath, dialogToken } = pending;
    const payload = JSON.parse(readFileSync(requestPath, 'utf8'));
    assert.equal(payload.toolName, tool);
    assert.equal(ipc.executions.get(payload.executionScope)?.requestId, page.active()[0]);
    assert.equal(scopes.has(payload.executionScope), false);
    scopes.add(payload.executionScope);
    const start = page.messages.length;
    assert.equal(await page.send(event, { channelId: requestId, requestId, dialogToken, ...reply }), true);
    await waitFor('answer', () => !page.active().length);
    assert.match(JSON.stringify(page.messages.slice(start)), expected);
    assert.equal(existsSync(requestPath), false);
    assert.equal(existsSync(responsePath), false);
  }
});
