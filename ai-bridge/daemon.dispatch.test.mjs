import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const daemon = fileURLToPath(new URL('./daemon.js', import.meta.url));

async function startDaemon(t, preload, install) {
  const home = mkdtempSync(join(tmpdir(), 'ccgui-daemon-dispatch-'));
  install?.(home);
  const setup = join(home, 'setup.mjs');
  writeFileSync(setup, preload);
  const child = spawn(process.execPath, ['--import', pathToFileURL(setup).href, daemon], {
    cwd: home,
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      HOME: home,
      USERPROFILE: home,
      TMPDIR: home,
      TEMP: home,
      TMP: home,
      __AI_BRIDGE_ENV_PROBED: '1',
      CC_GUI_TEST_EXISTING: 'original',
    },
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
    timeout: 10_000,
  });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    rmSync(home, { recursive: true, force: true });
  });

  const samples = [];
  child.on('message', sample => samples.push(sample));
  let stderr = '';
  child.stderr.on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const messages = [];
  async function readUntil(predicate) {
    for (;;) {
      const { value, done } = await lines.next();
      assert.equal(done, false, 'Daemon closed early. ' + stderr);
      const message = JSON.parse(value);
      messages.push(message);
      if (predicate(message)) return message;
    }
  }

  const write = (...requests) => {
    child.stdin.write(requests.map(request => JSON.stringify(request)).join('\n') + '\n');
  };
  await readUntil(message => message.event === 'ready');
  return { child, write, readUntil, messages, samples, closed, home, stderr: () => stderr };
}

// Drive the real idle reaper without sleeping for three minutes. The parent
// advances time only after observing the previous response on stdout.
const idleClock = `
  import { mock } from 'node:test';
  mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.now() });
  process.on('message', () => mock.timers.tick(180_001));
`;

test('idle cancellation replays the backlog once, in order, and retires the old token', async t => {
  const { child, write, readUntil, messages, closed } = await startDaemon(t, idleClock);
  const nextIdleCheck = () => {
    child.send('advance');
    return readUntil(message => message.event === 'idle_shutdown_request');
  };
  const { token } = await nextIdleCheck();
  assert.ok(Number.isInteger(token));
  const cancel = { method: 'idle_shutdown_cancel', params: { token } };
  const ack = { method: 'idle_shutdown_ack', params: { token } };
  write(
    { id: 'first', method: 'claude.resetRuntime', params: { runtimeSessionEpoch: 'a' } },
    { id: 'second', method: 'claude.resetRuntime', params: { runtimeSessionEpoch: 'b' } },
    { ...cancel, params: { token: token + 1 } },
    { ...ack, params: { token: token + 1 } },
    { id: 'probe', method: 'grok.getPlanUsage' },
    { id: 'alive', method: 'heartbeat' },
  );
  const probe = await readUntil(message => message.id === 'probe');
  assert.equal(probe.result.dormant, true);
  const heartbeat = await readUntil(message => message.id === 'alive');
  assert.equal(heartbeat.type, 'heartbeat');
  assert.deepEqual(messages.filter(message => message.id).map(message => message.id), ['probe', 'alive']);

  write(cancel, cancel, ack, { id: 'third', method: 'claude.resetRuntime' });
  await readUntil(message => message.id === 'third' && message.done);
  const next = await nextIdleCheck();
  assert.equal(next.token, token + 2);
  write(cancel, ack, { id: 'poll', method: 'grok.getPlanUsage' });
  assert.equal((await readUntil(message => message.id === 'poll')).result.dormant, true);
  write({ ...ack, params: { token: next.token } });
  const shutdown = await readUntil(message => message.event === 'shutdown');
  assert.equal(shutdown.reason, 'idle_timeout');
  assert.deepEqual(await closed, [0, null]);

  const completed = messages.filter(message => message.done && message.id !== 'probe' && message.id !== 'poll');
  assert.deepEqual(completed, ['first', 'second', 'third'].map(id => ({ id, done: true, success: true })));
  assert.deepEqual(messages.filter(message => message.line).map(({ id, line }) => [id, line]), [
    ['first', '[LIFECYCLE] resetRuntimePersistent targetEpoch=a'],
    ['second', '[LIFECYCLE] resetRuntimePersistent targetEpoch=b'],
    ['third', '[LIFECYCLE] resetRuntimePersistent targetEpoch=(all-runtimes)'],
  ]);
});

// Observe the test keys at the raw terminal write and its next microtask.
// Sampling inside a provider alone would miss an early or late restore.
const observeEnvironment = `
  const write = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk, ...args) => {
    const message = JSON.parse(String(chunk));
    if (message.done && message.id !== 'exit') {
      const sample = phase => process.send({
        id: message.id,
        phase,
        existing: process.env.CC_GUI_TEST_EXISTING,
        added: process.env.CC_GUI_TEST_NEW,
        forbidden: process.env.NODE_OPTIONS,
        controlled: process.env.MAX_THINKING_TOKENS,
      });
      sample('done');
      queueMicrotask(() => sample('after'));
    }
    return write(chunk, ...args);
  };
`;

test('request environment lasts through done and is restored after success and failure', async t => {
  const { write, readUntil, messages, samples, closed } = await startDaemon(t, observeEnvironment);
  const env = {
    CC_GUI_TEST_EXISTING: 'temporary',
    CC_GUI_TEST_NEW: 42,
    MAX_THINKING_TOKENS: '100',
    NODE_OPTIONS: '--no-warnings',
  };
  write(
    { id: 'ok', method: 'claude.resetRuntime', params: { env } },
    { id: 'error', method: 'unknown.method', params: { env } },
    { id: 'next', method: 'claude.resetRuntime' },
    { id: 'exit', method: 'shutdown' },
  );
  await readUntil(message => message.id === 'exit' && message.done);
  assert.deepEqual(await closed, [0, null]);
  assert.deepEqual(messages.filter(message => message.done), [
    { id: 'ok', done: true, success: true },
    { id: 'error', done: true, success: false, error: 'Unknown provider: unknown' },
    { id: 'next', done: true, success: true },
    { id: 'exit', done: true, success: true },
  ]);
  assert.deepEqual(samples, [
    { id: 'ok', phase: 'done', existing: 'temporary', added: '42' },
    { id: 'ok', phase: 'after', existing: 'original' },
    { id: 'error', phase: 'done', existing: 'temporary', added: '42' },
    { id: 'error', phase: 'after', existing: 'original' },
    { id: 'next', phase: 'done', existing: 'original' },
    { id: 'next', phase: 'after', existing: 'original' },
  ]);
});

// Keep a real provider turn open across a process-level error. The SDK does
// not settle its query until the parent has observed the unrelated failure.
function installControlledQuery(home) {
  const sdk = join(home, '.codemoss/dependencies/claude-sdk/node_modules/@anthropic-ai/claude-agent-sdk');
  mkdirSync(sdk, { recursive: true });
  writeFileSync(join(home, '.codemoss/config.json'), JSON.stringify({
    claude: { current: '__cli_login__', providers: {} },
  }));
  writeFileSync(join(sdk, 'package.json'), JSON.stringify({
    type: 'module', main: 'sdk.mjs', version: '0.3.296',
  }));
  const fixture = new URL('./services/claude/testing/scripted-query.js', import.meta.url);
  writeFileSync(join(sdk, 'sdk.mjs'), `
    import { createScriptedQuery, streamTextDelta } from ${JSON.stringify(fixture)};
    export function query(args) {
      const query = createScriptedQuery(args);
      query.waitForInput().then(input => {
        const finish = () => query.channel.enqueue({ type: 'result', is_error: false });
        const text = input.message.content[0].text;
        if (text === 'reuse') {
          query.channel.enqueue(streamTextDelta('first delta'));
          finish();
          query.waitForInput().then(() => {
            query.channel.enqueue(streamTextDelta('second delta'));
            finish();
          });
          return;
        }
        if (text === 'first input') {
          query.waitForInput().then(next => {
            query.channel.enqueue({
              type: 'assistant',
              message: { role: 'assistant', content: [{ type: 'text', text: next.message.content[0].text }] },
            });
            finish();
          });
          finish();
          return;
        }
        if (text === 'schedule exit') {
          // The continuation belongs to this query even when another turn
          // triggers it after this runtime has been retired.
          new Promise(resolve => process.once('message', resolve)).then(() => {
            console.log('[SEND_ERROR] stale');
            console.error('stale');
            process.stdout.write(Buffer.from('stale buffer\\n'), () => {
              process.stdout.write('stale text\\n', 'utf8', () => {
                process.stdout._originalStdoutWrite(JSON.stringify({
                  type: 'daemon', event: 'session_updated', sessionId: 'previous',
                }) + '\\n');
                try { process.exit(8); } catch { process.send('observed'); }
              });
            });
          });
          finish();
          return;
        }
        if (text === 'exit') {
          try { process.exit(7); } catch { /* The SDK recovers and returns a result. */ }
          finish();
          return;
        }
        function resume(action) {
          if (action !== 'resume') return;
          process.off('message', resume);
          console.log('provider resumed');
          finish();
        }
        process.on('message', resume);
        console.log('provider waiting');
      });
      return query;
    }
  `);
}

const detachedError = `
  process.once('message', fault => {
    // The listener is registered after the daemon's own listeners.
    process.once(fault === 'exit' ? 'uncaughtException' : fault, () => process.send('observed'));
    if (fault === 'unhandledRejection') void Promise.reject(new Error('background task'));
    else if (fault === 'exit') process.exit(2);
    else setImmediate(() => { throw new Error('background task'); });
  });
`;

for (const fault of ['unhandledRejection', 'uncaughtException', 'exit']) {
  test(`an unrelated ${fault} cannot finish or detach a running turn`, async t => {
    const d = await startDaemon(t, detachedError, installControlledQuery);
    d.write(
      { id: 'turn', method: 'claude.send', params: { cwd: d.home, message: 'wait' } },
      { id: 'queued', method: 'claude.resetRuntime' },
    );
    await d.readUntil(m => m.line === 'provider waiting');
    const observed = once(d.child, 'message');
    d.child.send(fault);
    assert.equal((await Promise.race([observed, d.closed]))[0], 'observed');
    d.write({ id: 'ping', method: 'heartbeat' });
    await d.readUntil(m => m.id === 'ping');
    d.child.send('resume');
    d.write({ id: 'exit', method: 'shutdown' });
    await d.readUntil(m => m.id === 'exit' && m.done);
    assert.deepEqual(await d.closed, [0, null]);
    assert.match(d.stderr(), fault === 'unhandledRejection' ? /Unhandled rejection/ : /Uncaught exception/);
    assert.doesNotMatch(d.stderr(), /background task|process\.exit\(2\) intercepted/);
    assert.deepEqual(d.messages.filter(m => m.done).map(m => [m.id, m.success]), [
      ['turn', true], ['queued', true], ['exit', true],
    ]);
    const resumed = d.messages.findIndex(m => m.id === 'turn' && m.line === 'provider resumed');
    assert.ok(resumed > d.messages.findIndex(m => m.id === 'ping'));
    assert.ok(resumed < d.messages.findIndex(m => m.done));
  });
}

test('the Claude turn sink owns deltas read by a persistent query from the previous send', async t => {
  const d = await startDaemon(t, '', installControlledQuery);
  const params = { cwd: d.home, runtimeSessionEpoch: 'warm', streaming: true };
  d.write(
    { id: 'one', method: 'claude.send', params: { ...params, message: 'reuse' } },
    { id: 'two', method: 'claude.send', params: { ...params, message: 'again' } },
    { id: 'exit', method: 'shutdown' },
  );
  await d.readUntil(m => m.id === 'exit' && m.done);
  assert.deepEqual(await d.closed, [0, null]);
  assert.ok(d.messages.some(m => m.id === 'two' && m.line === '[LIFECYCLE] reuseRuntime'));
  assert.deepEqual(d.messages.filter(m => m.line?.startsWith('[CONTENT_DELTA]')).map(m => [m.id, m.line]), [
    ['one', '[CONTENT_DELTA] "first delta"'], ['two', '[CONTENT_DELTA] "second delta"'],
  ]);
});

test('a reused Claude reader still delivers second-turn messages to the new command', async t => {
  const d = await startDaemon(t, '', installControlledQuery);
  const send = (id, message) => ({
    id, method: 'claude.send', params: { cwd: d.home, sessionId: 'shared', message },
  });
  d.write(send('a', 'first input'), send('b', 'second input'));
  await d.readUntil(m => m.id === 'b' && m.done);
  assert.ok(d.messages.some(m => m.id === 'b' && m.line?.includes('reuseRuntime')));
  const reply = d.messages.filter(m => m.line?.startsWith('[MESSAGE]') && m.line.includes('second input'));
  assert.deepEqual(reply.map(m => m.id), ['b']);
});

for (const id of ['same', 'next']) {
  test(`retired query cannot write to or finish a turn with ${id} request ID`, async t => {
    const d = await startDaemon(t, '', installControlledQuery);
    const send = (id, message) => ({ id, method: 'claude.send', params: { cwd: d.home, message } });
    d.write(send('same', 'schedule exit'), { id: 'reset', method: 'claude.resetRuntime' });
    await d.readUntil(m => m.id === 'reset' && m.done);
    d.write(send(id, 'wait'));
    await d.readUntil(m => m.line === 'provider waiting');
    const observed = once(d.child, 'message');
    d.child.send('trigger old exit');
    assert.equal((await Promise.race([observed, d.closed]))[0], 'observed');
    d.child.send('resume');
    d.write({ id: 'exit', method: 'shutdown' });
    await d.readUntil(m => m.id === 'exit' && m.done);
    assert.deepEqual(await d.closed, [0, null]);
    assert.deepEqual(d.messages.filter(m => m.done).map(m => [m.id, m.success]), [
      ['same', true], ['reset', true], [id, true], ['exit', true],
    ]);
    assert.ok(d.messages.some(m => m.id === id && m.line === 'provider resumed'));
    assert.ok(d.messages.some(m => m.event === 'session_updated' && m.sessionId === 'previous'));
    assert.deepEqual(d.messages.filter(m => /stale/.test(m.line ?? m.stderr ?? m.message)), []);
    assert.doesNotMatch(d.stderr(), /stale/);
  });
}

test('a provider that catches process.exit cannot send a second terminal', async t => {
  const d = await startDaemon(t, '', installControlledQuery);
  d.write(
    { id: 'turn', method: 'claude.send', params: { cwd: d.home, message: 'exit' } },
    { id: 'exit', method: 'shutdown' },
  );
  await d.readUntil(m => m.id === 'exit' && m.done);
  assert.deepEqual(await d.closed, [0, null]);
  assert.deepEqual(d.messages.filter(m => m.done), [
    { id: 'turn', done: true, success: false, error: 'process.exit(7) intercepted by daemon' },
    { id: 'exit', done: true, success: true },
  ]);
});

function installOfflineCli(home) {
  for (const name of ['grok.cjs', 'agy.cjs', 'zcode.cjs']) {
    const file = join(home, name);
    copyFileSync(new URL('../scripts/test/offline-cli.cjs', import.meta.url), file);
    chmodSync(file, 0o700);
  }
  if (process.platform === 'win32') {
    writeFileSync(join(home, 'agy.cmd'), '@node "%~dp0agy.cjs" %*');
  }
}

const offlineCli = `
  import { join } from 'node:path';
  process.env.ZCODE_CLI_PATH = join(process.env.HOME, 'zcode.cjs');
  process.env.GROK_CLI_PATH = join(process.env.HOME, 'grok.cjs');
  process.env.GEMINI_BIN = join(process.env.HOME, process.platform === 'win32' ? 'agy.cmd' : 'agy.cjs');
  process.env.CCGUI_AGY_VERSION = '1.5.22';
  process.env.CCGUI_OFFLINE = '1';
  process.env.CCGUI_VSCODE_CLI = '1';
`;

test('VS routes queued CLI cancellation and Codex quota independently of the active send', async t => {
  const d = await startDaemon(t, offlineCli, installOfflineCli);
  const send = (id, message) => ({ id, method: 'zcode.send', params: { turnId: id, message, cwd: d.home } });
  const stop = (id, turnId, provider = 'zcode') => ({ id, method: 'cli.abortTurn', params: { provider, turnId } });
  d.write(send('active', 'hold'));
  await d.readUntil(m => m.id === 'active' && m.line?.includes('offline response'));
  d.write(
    send('queued', 'must not reach the CLI'),
    stop('wrong', 'active', 'grok'),
    { id: 'stale', method: 'abort', params: { targetRequestIds: ['other'] } },
    stop('cancel', 'queued'),
    stop('duplicate', 'queued'),
    { id: 'quota', method: 'codex.getRateLimits', params: {
      authMode: 'managed', channelId: 'managed', codexCommandPrefix: [process.execPath, '--version'],
    } },
  );
  const quota = await d.readUntil(m => m.id === 'quota' && m.done);
  assert.deepEqual(quota.result, { reasonCode: 'api_key_mode' });
  assert.deepEqual(d.messages.filter(m => m.done).map(m => [m.id, m.success]).sort(), [
    ['cancel', true], ['duplicate', false], ['quota', true], ['stale', false], ['wrong', false],
  ]);
  d.write(stop('stop', 'active'), send('failed', 'auth-fail'), send('next', 'ok'));
  await d.readUntil(m => m.id === 'next' && m.done);
  d.write(stop('late', 'active'), { id: 'exit', method: 'shutdown' });
  await d.readUntil(m => m.id === 'exit' && m.done);
  assert.deepEqual(await d.closed, [0, null]);
  assert.deepEqual(d.messages.filter(m => m.done).map(m => [m.id, m.success]).sort(), [
    ['active', false], ['cancel', true], ['duplicate', false], ['exit', true], ['failed', false],
    ['late', false], ['next', true], ['queued', false], ['quota', true], ['stale', false], ['stop', true], ['wrong', false],
  ]);
  assert.ok(!d.messages.some(m => m.id === 'queued' && m.line));
  assert.equal(d.messages.find(m => m.id === 'failed' && m.done).error, 'ZCode send failed');
});

test('invalid command input is rejected without logging its payload or losing the next probe', async t => {
  const d = await startDaemon(t, '');
  d.child.stdin.write('{"method":"private-payload"\n');
  d.write(
    null,
    { id: 'broken', method: 'claude.resetRuntime', params: ['private-payload'] },
    { id: 'next', method: 'heartbeat' },
    { id: 'exit', method: 'shutdown' },
  );
  await d.readUntil(m => m.id === 'exit' && m.done);
  assert.deepEqual(await d.closed, [0, null]);
  assert.equal(d.messages.find(m => m.id === 'broken' && m.done)?.success, false);
  assert.equal(d.messages.find(m => m.id === 'next')?.type, 'heartbeat');
  assert.doesNotMatch(d.stderr(), /private-payload/);
});

for (const provider of ['grok', 'gemini', 'zcode']) {
  test(`${provider} reuses a CLI session and streams deltas under each send ID`, async t => {
    const d = await startDaemon(t, offlineCli, installOfflineCli);
    let sessionId;
    for (const id of ['first', 'second']) {
      d.write({ id, method: provider + '.send', params: { cwd: d.home, message: id, sessionId } });
      const done = await d.readUntil(m => m.id === id && m.done);
      assert.equal(done.success, true, done.error);
      const lines = d.messages.filter(m => m.id === id && m.line).map(m => m.line);
      const session = lines.find(line => line.startsWith('[SESSION_ID] '))?.slice(13);
      assert.ok(session);
      if (id === 'first') sessionId = session;
      else assert.equal(session, sessionId);
      assert.ok(lines.some(line => line.startsWith('[CONTENT_DELTA]') && line.includes('offline response')), id);
      assert.ok(!lines.some(line => line.includes('late-frame')));
    }
    d.write({ id: 'exit', method: 'shutdown' });
    await d.readUntil(m => m.id === 'exit' && m.done);
    assert.deepEqual(await d.closed, [0, null]);
  });
}

test('retained Codex peer emits end markers under each send ID and independent daemon events', async t => {
  const d = await startDaemon(t, '');
  const peer = fileURLToPath(new URL('./services/codex/testing/codex-stdio-peer.js', import.meta.url));
  for (const id of ['first', 'second']) {
    d.write({ id, method: 'codex.send', params: {
      cwd: d.home, channelId: 'markers', threadId: 'th-test-root-0001', clientMessageId: id, message: id,
      codexCommandPrefix: [process.execPath, peer, '--scenario', 'editor-context'],
    } });
    const done = await d.readUntil(m => m.id === id && m.done);
    assert.equal(done.success, true, done.error);
    assert.equal(d.messages.filter(m => m.id === id && m.line?.startsWith('[MESSAGE_END]')).length, 1, id);
  }
  const starts = d.messages.filter(m => m.event === 'codex_event' && m.kind === 'turnStarted');
  assert.deepEqual(starts.map(m => m.runtimeGeneration), [1, 1]);
  d.write({ id: 'exit', method: 'shutdown' });
  await d.readUntil(m => m.id === 'exit' && m.done);
  assert.deepEqual(await d.closed, [0, null]);
});
