import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { loadHost } from './test/load-host.mjs';

const { sanitizeProjectPath } = loadHost('src/bridge/services/historyEntrypoint.ts');

function isolatedHome(t) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccgui-history-load-')));
  const previous = { ...process.env };
  const env = {
    HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), GROK_HOME: path.join(home, '.grok'),
    PI_CODING_AGENT_SESSION_DIR: path.join(home, '.omp/sessions'),
    MINIMAX_CODE_HOME: path.join(home, '.minimax'), DSH_HOME: path.join(home, '.dsh'),
    ZCODE_HOME: path.join(home, '.zcode'),
  };
  Object.assign(process.env, env);
  t.after(() => {
    for (const key of Object.keys(env)) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  assert.equal(os.homedir(), home);
  const project = path.join(home, 'a-b'), other = path.join(home, 'a_b'), nested = path.join(project, 'child');
  for (const dir of [nested, other]) fs.mkdirSync(dir, { recursive: true });
  function write(relative, ...rows) {
    const file = path.join(home, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    assert.ok(fs.realpathSync(path.dirname(file)).startsWith(home + path.sep));
    fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  }
  return { home, project, other, nested, write };
}

async function fixture(t, channels) {
  const { home, project, other, nested, write } = isolatedHome(t);
  const { bridge, webview, messages, writes, state } = bridgeFixture(project);
  if (channels) {
    write('ai-bridge/channel-manager.js');
    const vscode = { workspace: { getConfiguration: () => ({ get: () => process.execPath }) } };
    const { HistoryService } = loadHost('src/bridge/services/HistoryService.ts', vscode, { child_process: channels });
    bridge.context.extensionPath = home;
    bridge._historyService = new HistoryService(bridge.context, { appendLine() {} }, () => {}, () => project);
  }
  bridge._dispatcher = bridge._createDispatcher();
  const post = data => bridge.handleWebviewMessage({ epoch: 1, revision: 1, ...data }, webview);
  await post({ type: 'page_open' });
  await post({ type: 'bridge', payload: 'frontend_ready:' });
  let sequence = 0;
  const request = (event, data) => post({
    type: 'bridge', requestId: String(++sequence), payload: event + ':' + JSON.stringify(data),
  });
  await request('send_message', { text: 'running' });
  const turn = writes[0].id;
  async function load(provider, sessionId, accepted) {
    messages.length = 0;
    await request('load_session', { provider, sessionId });
    const receipt = messages.find(item => item.type === 'bridge_result');
    assert.equal(receipt?.success, accepted, provider + '/' + sessionId);
    const transcript = messages.find(item => item.type === 'session_messages');
    if (accepted) {
      assert.ok(transcript);
      assert.equal(bridge._sessions.get(webview).sessionId, sessionId);
      assert.equal(bridge._sessions.request(turn), undefined);
      return JSON.parse(transcript.content);
    }
    assert.equal(transcript, undefined);
    bridge._handleDaemonLine({ id: turn, line: '[CONTENT_DELTA] "still running"' });
    assert.equal(messages.at(-1)?.content, 'still running');
  }
  return { project, other, nested, write, load, state, bridge };
}

for (const source of ['archived_sessions', 'sessions']) {
  test('Codex ' + source + ' requires matching native metadata even when text mentions a target ID', async t => {
    const { project, other, nested, write, load } = await fixture(t);
    const body = { type: 'event_msg', payload: { type: 'user_message', message: 'mentions requested' } };
    write('.codex/' + source + '/wrong.jsonl', { type: 'session_meta', payload: { id: 'other', cwd: project } }, body);
    await load('codex', 'requested', false);
    write('.codex/' + source + '/conflict.jsonl', {
      type: 'session_meta', payload: { id: 'wrong', session_id: 'requested', cwd: project },
    }, body);
    await load('codex', 'requested', false);
    write('.codex/' + source + '/sibling.jsonl', { type: 'session_meta', payload: { id: 'requested', cwd: other } }, body);
    await load('codex', 'requested', false);
    write('.codex/' + source + '/valid.jsonl', { type: 'session_meta', payload: { id: 'requested', cwd: nested } },
      { type: 'event_msg', payload: { type: 'user_message', message: 'match' } });
    assert.equal((await load('codex', 'requested', true))[0].content, 'match');
  });
}

test('legacy Codex cache keys cannot authorize a switch across colliding workspace names', async t => {
  const { project, other, load, state, bridge } = await fixture(t);
  const key = sanitizeProjectPath(other) + '::shared';
  assert.equal(key, sanitizeProjectPath(project) + '::shared');
  const old = { messages: [{ type: 'user', content: 'foreign' }] };
  state.set('ccg.codexHistoryCache', { [key]: structuredClone(old) });
  await load('codex', 'shared', false);
  bridge._historyService.appendCodexHistoryMessage('shared', 'user', 'local');
  assert.equal((await load('codex', 'shared', true))[0].content, 'local');
  assert.deepEqual(state.get('ccg.codexHistoryCache')[key], old);
});

test('Claude project-directory collisions require both native session and workspace', async t => {
  const { project, other, nested, write, load } = await fixture(t);
  const session = '.claude/projects/' + sanitizeProjectPath(project) + '/shared.jsonl';
  const row = { type: 'user', sessionId: 'shared', message: { role: 'user', content: 'example' } };
  write(session, row);
  await load('claude', 'shared', false);
  write(session, { ...row, cwd: other });
  await load('claude', 'shared', false);
  write(session, { ...row, sessionId: 'different', cwd: project });
  await load('claude', 'shared', false);
  write(session, { ...row, cwd: nested });
  assert.equal((await load('claude', 'shared', true))[0].content, 'example');
});

const cliSessions = {
  grok: (write, cwd, name) => write('.grok/sessions/' + encodeURIComponent(cwd.replaceAll('\\', '/')) + '/same/chat_history.jsonl',
    { type: 'user', content: [{ type: 'text', text: name }] }),
  omp: (write, cwd, name) => write('.omp/sessions/' + name + '/same.jsonl',
    { type: 'session', id: 'same', cwd }, { type: 'message', message: { role: 'user', content: name } }),
  minimax: (write, cwd, name) => write('.minimax/v2/sessions/2026/01/01/' + name + '/snapshot.json',
    { record: { sessionId: 'same', workspaceDir: cwd }, displayMessages: [{ role: 'user', msg_content: name }] }),
};

for (const [provider, create] of Object.entries(cliSessions)) {
  test(provider + ' never falls back to a sibling or parent when a workspace is specified', async t => {
    const { project, other, nested, write, load } = await fixture(t);
    create(write, other, 'a-sibling');
    await load(provider, 'same', false);
    create(write, path.dirname(project), 'b-parent');
    await load(provider, 'same', false);
    create(write, nested, 'c-child');
    assert.match(JSON.stringify(await load(provider, 'same', true)), /c-child/);
  });
}

for (const provider of ['dsh', 'zcode']) {
  test(provider + ' verifies membership before resuming a remote history session', async t => {
    const calls = [];
    const channels = {
      spawn(_node, [_script, runtime, command]) {
        const stdin = new PassThrough(), stdout = new PassThrough();
        const child = Object.assign(new EventEmitter(), { stdin, stdout, exitCode: 0 });
        stdin.once('data', bytes => {
          const input = JSON.parse(String(bytes));
          calls.push([runtime, command, input.sessionId ?? input.cwd]);
          const result = command === 'listSessions'
            ? { sessions: [
                { provider, sessionId: 'local', cwd: input.cwd },
                { provider, sessionId: 'outside', cwd: path.dirname(input.cwd) },
                { provider: 'other', sessionId: 'wrong', cwd: input.cwd },
              ] }
            : { sessionId: input.sessionId, messages: [{ type: 'user', content: 'loaded' }] };
          stdout.write(JSON.stringify({ success: true, provider, ...result }) + '\n');
          child.emit('close');
        });
        return child;
      },
    };
    const { load, project } = await fixture(t, channels);
    await load(provider, 'foreign', false);
    await load(provider, 'outside', false);
    await load(provider, 'wrong', false);
    assert.deepEqual(calls, Array(3).fill([provider, 'listSessions', project]));
    assert.equal((await load(provider, 'local', true))[0].content, 'loaded');
  });
}

test('direct Claude persistence scopes a new transcript to its real workspace', async t => {
  const { project, other, load } = await fixture(t);
  const { persistJsonlMessage } = await import('../ai-bridge/services/claude/session-service.js');
  persistJsonlMessage('direct', project, { type: 'user', cwd: other, message: { role: 'user', content: 'direct' } });
  const file = path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', sanitizeProjectPath(project), 'direct.jsonl');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).cwd, project);
  await load('claude', 'direct', true);
});
