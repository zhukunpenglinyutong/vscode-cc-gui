import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { getCodexCliIntegrity } from './utils/codex-cli-integrity.js';

const fixture = (name) => fileURLToPath(new URL('./testing/' + name, import.meta.url));

async function launch(t) {
  const home = mkdtempSync(join(tmpdir(), 'ccgui-daemon-'));
  mkdirSync(join(home, '.codemoss'));
  writeFileSync(join(home, '.codemoss/config.json'), JSON.stringify({
    claude: { current: '__cli_login__', providers: {} },
  }));
  const child = spawn(process.execPath, [fixture('daemon-turns.mjs')], {
    cwd: home, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10000,
    env: {
      HOME: home, USERPROFILE: home, TMPDIR: home, TEMP: home, TMP: home,
      CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
      CLAUDE_PERMISSION_DIR: join(home, 'ipc'), __AI_BRIDGE_ENV_PROBED: '1',
      GROK_CLI_PATH: process.execPath, ZCODE_HOME: join(home, '.zcode'), ZCODE_CLI_PATH: fixture('zcode.cjs'),
    },
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.stdin.end();
    await closed;
    rmSync(home, { recursive: true, force: true });
  });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const events = [];
  const until = async (matches) => {
    while (!events.some(matches)) {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'daemon exited before expected response');
      if (value.startsWith('{')) events.push(JSON.parse(value));
    }
    return events.find(matches);
  };
  await until((e) => e.event === 'ready');
  return {
    home, events, until,
    send: (...requests) => child.stdin.write(requests.map((req) => JSON.stringify(req)).join('\n') + '\n'),
    done: (id) => until((e) => e.id === id && e.done),
  };
}

const abort = (id, targetRequestIds) => ({ id, method: 'abort', params: { targetRequestIds } });
const ask = (id, provider, sessionId) => ({
  id, method: provider + '.send', params: { sessionId, message: 'test', runtimeSessionEpoch: id },
});

test('stopping Grok does not interrupt a concurrent Claude request', async (t) => {
  const daemon = await launch(t);
  daemon.send(ask('p', 'claude', 'held'));
  await daemon.until((e) => e.id === 'p' && e.line === '[MESSAGE_START]');
  daemon.send(ask('q', 'grok', 'g'));
  const delta = await daemon.until((e) => e.line?.startsWith('[CONTENT_DELTA]'));
  daemon.send(abort('cancel', ['q']));
  await daemon.done('q');
  daemon.send({ method: 'heartbeat', id: 'probe' });
  const probe = await daemon.until((e) => e.id === 'probe');
  assert.equal(probe.runtimes.claude.activeTurnEpoch, 'p');
  assert.equal(delta.id, 'q');
  daemon.send(abort('stop', ['p']));
  await daemon.done('p');
});

test('abort during preparation never submits the prompt', async (t) => {
  const daemon = await launch(t);
  daemon.send({ ...ask('p', 'claude', 'early'), confirm: true }, abort('cancel', ['p']));
  const done = await daemon.done('p');
  assert.equal(daemon.events.some((e) => e.line === '[MESSAGE_START]'), false);
  assert.equal(daemon.events.filter(e => e.id === 'p' && e.type === 'accepted').length, 1);
  assert.equal(done.cancelled, true);
});

test('background title retains its request id after done', async (t) => {
  const daemon = await launch(t);
  daemon.send(ask('p', 'claude', 't'));
  await daemon.done('p');
  const event = await daemon.until((e) => e.event === 'title_generated');
  assert.equal(event.id, 'p');
});

test('reusing the ZCode client drops prior turn frames and delivers deltas to this send', async (t) => {
  const daemon = await launch(t);
  for (const id of ['one', 'two']) {
    daemon.send(ask(id, 'zcode', 'thread'));
    assert.equal((await daemon.done(id)).success, true);
  }
  const deltas = daemon.events.filter((e) => e.line?.startsWith('[CONTENT_DELTA]'));
  assert.deepEqual(deltas.map((e) => [e.id, e.line]), [
    ['one', '[CONTENT_DELTA] "current"'], ['two', '[CONTENT_DELTA] "current"'],
  ]);
});

test('invalid or missing abort targets cannot cancel unrelated requests', async (t) => {
  const daemon = await launch(t);
  daemon.send(ask('p', 'claude', 'held'));
  await daemon.until((e) => e.id === 'p' && e.line === '[MESSAGE_START]');
  for (const [id, targets] of [['invalid', 'p'], ['missing', undefined], ['mixed', ['p', 3]]]) {
    daemon.send(abort(id, targets));
    assert.equal((await daemon.done(id)).success, false);
  }
  daemon.send(abort('empty', []), abort('late', ['unknown']), { method: 'heartbeat', id: 'probe' });
  const probe = await daemon.until((e) => e.id === 'probe');
  assert.equal(probe.runtimes.claude.activeTurnEpoch, 'p');
  daemon.send(abort('stop', ['p']));
  assert.equal((await daemon.done('p')).cancelled, true);
});

function fakeCodex(home) {
  const sdk = join(home, '.codemoss/dependencies/codex-sdk');
  const packages = join(sdk, 'node_modules');
  const { platformPackage } = getCodexCliIntegrity(sdk);
  for (const pkg of ['@openai/codex', '@openai/codex-sdk', platformPackage]) {
    mkdirSync(join(packages, pkg), { recursive: true });
    writeFileSync(join(packages, pkg, 'package.json'), '{}');
  }
  const { checkedPaths } = getCodexCliIntegrity(sdk);
  const binary = checkedPaths.at(-1);
  mkdirSync(dirname(binary), { recursive: true });
  writeFileSync(binary, '', { mode: 0o700 });
  writeFileSync(join(packages, '@openai/codex-sdk/index.mjs'), 'export class Codex {}');
  const bin = join(packages, '@openai/codex/bin');
  mkdirSync(bin);
  copyFileSync(fixture('codex.cjs'), join(bin, 'codex.js'));
  return () => readFileSync(join(bin, 'commands'), 'utf8').trim().split('\n');
}

test('Codex only falls back to exec before submitting turn/start', async (t) => {
  const daemon = await launch(t);
  const commands = fakeCodex(daemon.home);
  for (const threadId of ['refused', 'exit', 'unsupported']) {
    daemon.send({ id: threadId, method: 'codex.send', params: { threadId, message: 'test', streaming: true } });
    await daemon.done(threadId);
    if (threadId === 'refused') assert.deepEqual(commands(), ['app-server']);
  }
  assert.deepEqual(commands(), ['app-server', 'app-server', 'app-server', 'exec']);
});

test('the older of two active Grok runtimes can stop while the second continues', async (t) => {
  const daemon = await launch(t);
  for (const suffix of ['', '2']) {
    daemon.send(ask('q' + suffix, 'grok', 'g' + suffix));
    await daemon.until((e) => e.id === 'q' + suffix && e.line?.startsWith('[CONTENT_DELTA]'));
  }
  daemon.send(abort('cancel', ['q']));
  await daemon.done('cancel');
  daemon.send({ method: 'heartbeat', id: 'probe' });
  const probe = await daemon.until((e) => e.id === 'probe');
  assert.equal(probe.runtimes.grok.runtimeCount, 1);
  assert.equal((await daemon.done('q')).cancelled, true);
  assert.equal(daemon.events.some((e) => e.id === 'q2' && e.done), false);
  daemon.send(abort('finish', ['q2']));
  assert.equal((await daemon.done('q2')).cancelled, true);
});

test('Codex cancellation before the first delta never launches exec', async (t) => {
  const daemon = await launch(t);
  const commands = fakeCodex(daemon.home);
  daemon.send({ id: 'c', method: 'codex.send', params: { threadId: 'wait', message: 'test', streaming: true } });
  await daemon.until((e) => e.id === 'c' && e.line === '[STREAM_HEARTBEAT]');
  daemon.send(abort('stop', ['c']));
  assert.equal((await daemon.done('c')).cancelled, true);
  assert.deepEqual(commands(), ['app-server']);
});
