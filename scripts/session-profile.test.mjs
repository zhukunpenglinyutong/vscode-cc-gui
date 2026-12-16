import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { sessionProfile } from './test/session-profile.mjs';
import { loadHost } from './test/load-host.mjs';

async function launch(t) {
  const { root, env } = sessionProfile();
  const cwd = join(root, 'P');
  const ipc = join(env.TMPDIR, 'test-ipc');
  mkdirSync(ipc, { mode: 0o700 });
  for (const dir of [cwd, ipc, env.HOME, env.USERPROFILE, env.CLAUDE_CONFIG_DIR, env.CODEX_HOME]) {
    assert.ok(realpathSync(dir).startsWith(root + sep));
  }
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  const entry = fileURLToPath(new URL('../ai-bridge/daemon.js', import.meta.url));
  const child = spawn(process.execPath, [entry], {
    cwd, timeout: 15000, stdio: ['pipe', 'pipe', 'ignore'],
    env: { ...env, CLAUDE_PERMISSION_DIR: ipc, CLAUDE_SESSION_ID: 'fixture' },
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
  return { ipc, env, send, until, done: id => until(event => event.id === id && event.done) };
}

const text = events => events.filter(event => event.line?.startsWith('[CONTENT_DELTA] '))
  .map(event => JSON.parse(event.line.slice('[CONTENT_DELTA] '.length))).join('');

for (const provider of ['claude', 'codex']) {
  test('offline profile supports reply, hold, cancellation and retry for ' + provider, async t => {
    const daemon = await launch(t);
    const { getSdkStatus } = loadHost('src/setupWizardHelpers.ts');
    const ask = (id, message) => daemon.send(id, provider + '.send', { message, streaming: true });
    ask('a', 'hello');
    assert.match(text(await daemon.done('a')), new RegExp(provider + ' 离线回复', 'i'));
    assert.equal(getSdkStatus(provider + '-sdk', daemon.env.HOME).installed, true);
    ask('b', 'hold');
    const held = await daemon.until(event => event.id === 'b' && (event.done || event.line?.includes('等待停止')));
    assert.match(text(held), /等待停止/);
    daemon.send('abort', 'abort', { targetRequestIds: ['b'] });
    assert.equal((await daemon.done('b')).at(-1).cancelled, true);
    ask('c', 'retry');
    assert.match(text(await daemon.done('c')), /离线回复/);
  });
}

test('offline Claude uses real request files for permission and question callbacks', async t => {
  const daemon = await launch(t);
  for (const [message, tool, prefix, reply, expected] of [
    ['approve', 'Bash', 'request-', { allow: true }, /已允许/],
    ['approve ask', 'AskUserQuestion', 'ask-user-question-', { answers: { color: '蓝' } }, /已回答/],
    ['approve', 'Bash', 'request-', { allow: false }, /已拒绝/],
    ['approve ask', 'AskUserQuestion', 'ask-user-question-', { answers: {} }, /已拒绝/],
  ]) {
    const id = 'dialog-' + tool + expected.source;
    daemon.send(id, 'claude.send', { message, streaming: true });
    const deadline = Date.now() + 5000;
    let request;
    while (!(request = readdirSync(daemon.ipc).find(name => name.startsWith(prefix)))) {
      assert.ok(Date.now() < deadline, 'daemon did not create a request');
      await delay(20);
    }
    const file = join(daemon.ipc, request);
    const payload = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(payload.bridgeRequestId, id);
    assert.equal(payload.toolName, tool);
    const response = join(daemon.ipc, request.replace(/^(request-|ask-user-question-)/,
      tool === 'Bash' ? 'response-' : 'ask-user-question-response-'));
    writeFileSync(response, JSON.stringify(reply), { flag: 'wx' });
    assert.match(text(await daemon.done(id)), expected);
    assert.equal(existsSync(file), false);
    assert.equal(existsSync(response), false);
  }
});
