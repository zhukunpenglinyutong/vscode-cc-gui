import { afterEach, beforeEach, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadHost } from '../../scripts/test/load-host.mjs';
import { sanitizeProjectPath } from '../bridge/services/historyEntrypoint.ts';

let home: string;
let project: string;
let other: string;
let service: ReturnType<typeof loadHost>['HistoryService'];
const selected: string[] = [];
const state = new Map<string, unknown>();
const busy = new Set<string>();
const original = { ...process.env };

function page() {
  const messages: Array<{type: string; content: string}> = [];
  return {
    messages,
    postMessage(message: {type: string; content: string}) { messages.push(message); },
    last() { return JSON.parse(messages.at(-1)!.content); },
  };
}

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'delete-history-')));
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, '.codex'),
    CLAUDE_CONFIG_DIR: path.join(home, '.claude'), GROK_HOME: path.join(home, '.grok'),
    PI_CODING_AGENT_SESSION_DIR: path.join(home, '.omp/agent/sessions') });
  assert.equal(os.homedir(), home);
  project = path.join(home, 'P');
  other = path.join(home, 'Q');
  for (const dir of [project, other, process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME]) {
    fs.mkdirSync(dir!, { recursive: true });
    assert.ok(fs.realpathSync(dir!).startsWith(home + path.sep));
  }
  state.clear();
  busy.clear();
  selected.length = 0;
  reloadHistoryService();
});

function reloadHistoryService() {
  const { HistoryService } = loadHost('src/bridge/services/HistoryService.ts', {}, {
    fs: { ...fs, unlinkSync(file: string) {
      assert.ok(fs.realpathSync(file).startsWith(home + path.sep));
      selected.push(file);
      fs.unlinkSync(file);
    } },
  });
  const globalState = {
    get: (key: string) => state.get(key),
    update: async (key: string, value: unknown) => { state.set(key, value); },
  };
  service = new HistoryService({ globalState }, { appendLine() {} }, () => {}, () => project,
    (_provider: string, id: string) => busy.has(id));
}

afterEach(() => {
  for (const key of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR', 'GROK_HOME', 'PI_CODING_AGENT_SESSION_DIR']) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
  fs.rmSync(home, { recursive: true, force: true });
});

function fileAt(rel: string, ...rows: object[]) {
  const file = path.join(home, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n');
  return file;
}

function claude(id: string, cwd = project) {
  return fileAt(path.join('.claude/projects', sanitizeProjectPath(cwd), id + '.jsonl'),
    { type: 'user', sessionId: id, cwd, message: { role: 'user', content: 'Example' } });
}

function codex(name: string, id: string, cwd: string, message = 'Example') {
  return fileAt('.codex/' + name + '.jsonl',
    { type: 'session_meta', payload: { id, cwd } },
    { type: 'event_msg', payload: { type: 'user_message', message } });
}

it('deletes only a listed P session, never same-ID Q or another channel mentioning its ID', async () => {
  const target = claude('abc');
  const others = [claude('abc', other), codex('archived_sessions/other', 'def', project, 'see abc')];
  const before = others.map(file => fs.readFileSync(file));
  const view = page();
  service.loadHistoryData('claude', view);
  await service.deleteHistorySession(JSON.stringify({ sessionId: 'abc', requestId: 'r-1', provider: 'claude' }), view);
  assert.deepEqual(selected, [target]);
  assert.deepEqual(others.map(file => fs.readFileSync(file)), before);
  assert.equal(view.last().requestId, 'r-1');
  assert.equal(view.last().success, true);
});

it('accepts a batch object but removes only successful targets and their metadata', async () => {
  const target = claude('ready');
  const active = claude('writing');
  busy.add('writing');
  const view = page();
  service.loadHistoryData('claude', view);
  for (const sessionId of ['ready', 'writing']) {
    await service.updateHistoryTitle(JSON.stringify({ sessionId, title: 'custom ' + sessionId }), view);
    await service.toggleFavoriteSession(sessionId, view);
  }
  service.loadHistoryData('claude', view);
  assert.ok(view.last().sessions.every((s: { title: string; isFavorited: boolean }) =>
    s.isFavorited && s.title.startsWith('custom ')));
  const request = { sessionIds: ['ready', 'writing', 'missing', 'ready'], provider: 'claude', requestId: 'r-2' };
  await service.deleteHistorySessions(JSON.stringify(request), view);
  assert.deepEqual(selected, [target]);
  assert.ok(fs.existsSync(active));
  const result = view.last();
  assert.equal(result.success, false);
  assert.equal(result.deleted, 1);
  assert.equal(result.requestId, 'r-2');
  assert.deepEqual(result.sessionIds, ['ready']);
  assert.deepEqual(result.results.map((item: {code: string}) => item.code), ['deleted', 'busy', 'notListed']);
  claude('ready');
  service.loadHistoryData('claude', view);
  const fresh = view.last().sessions.find((row: {sessionId: string}) => row.sessionId === 'ready');
  const kept = view.last().sessions.find((row: {sessionId: string}) => row.sessionId === 'writing');
  assert.equal(fresh.isFavorited, false);
  assert.notEqual(fresh.title, 'custom ready');
  assert.equal(kept.isFavorited, true);
  assert.equal(kept.title, 'custom writing');
});

it('legacy inputs inherit a verified view list only, including exact Codex native ownership', async () => {
  const target = codex('sessions/date/rollout-one', 'sid', project);
  const otherProject = codex('sessions/date/rollout-two', 'sid', other);
  const mentioned = codex('archived_sessions/sid-ref', 'other', project, 'mentions sid');
  const cacheKey = sanitizeProjectPath(project) + '::sid';
  const otherKey = sanitizeProjectPath(other) + '::sid';
  state.set('ccg.codexHistoryCache', { [cacheKey]: { messages: [] }, [otherKey]: { messages: [] } });
  const view = page();
  service.loadHistoryData('codex', view);
  const differentView = page();
  await service.deleteHistorySession('sid', differentView);
  assert.equal(differentView.last().success, false);
  assert.deepEqual(selected, []);
  await service.deleteHistorySessions('["sid"]', view);
  assert.deepEqual(selected, [target]);
  assert.deepEqual(state.get('ccg.codexHistoryCache'), { [cacheKey]: { messages: [] }, [otherKey]: { messages: [] } });
  assert.ok(fs.existsSync(otherProject));
  assert.ok(fs.existsSync(mentioned));
  service.loadHistoryData('codex', view);
  await service.deleteHistorySession('other', view);
  assert.deepEqual(selected, [target, mentioned]);
});

it('rejects stale snapshots, workspace changes, unsupported channels, bad inputs and duplicate sources', async () => {
  const view = page();
  const target = claude('safe');
  service.loadHistoryData('claude', view);
  for (const payload of ['', '[]', '{}', '[null]', '["safe", "."]', '{"provider":"claude","sessionIds":"safe"}',
    '{"provider":"codex","sessionIds":["safe"],"requestId":"wrong"}', '{"sessionIds":["safe"],"requestId":"r"}']) {
    await service.deleteHistorySessions(payload, view);
    assert.equal(view.last().success, false, payload);
  }
  fs.appendFileSync(target, '{}\n');
  await service.deleteHistorySession('safe', view);
  assert.equal(view.last().success, false);
  service.loadHistoryData('claude', view);
  const old = view.last().listId;
  service.loadHistoryData('claude', view);
  await service.deleteHistorySession(JSON.stringify({ sessionId: 'safe', requestId: 'r1', provider: 'claude', listId: old }), view);
  assert.equal(view.last().success, false);
  const p = project;
  project = other;
  await service.deleteHistorySession('safe', view);
  assert.equal(view.last().success, false);
  project = p;
  service.loadHistoryData('kimi', view);
  await service.deleteHistorySession('safe', view);
  assert.equal(view.last().success, false);
  codex('sessions/one', 'same', project);
  codex('archived_sessions/two', 'same', project);
  service.loadHistoryData('codex', view);
  await service.deleteHistorySession(JSON.stringify({ sessionId: 'same', provider: 'codex', requestId: 'different' }), view);
  assert.equal(view.last().success, false);
  assert.deepEqual(selected, []);
});

it('rejects a conflicting native ID, a changed file and symlink aliases', async () => {
  const target = claude('name');
  fs.appendFileSync(target, JSON.stringify({ type: 'user', sessionId: 'different', cwd: project }) + '\n');
  const alias = path.join(path.dirname(target), 'alias.jsonl');
  if (process.platform !== 'win32') fs.symlinkSync(claude('alias', other), alias);
  const view = page();
  service.loadHistoryData('claude', view);
  await service.deleteHistorySessions('["name","alias"]', view);
  assert.equal(view.last().success, false);
  assert.deepEqual(selected, []);
});

it('supports exact OMP native file ownership without resolving to other projects', async () => {
  const target = fileAt('.omp/agent/sessions/p/ts_omp-id.jsonl', { type: 'session', id: 'omp-id', cwd: project });
  const extra = fileAt('.omp/agent/sessions/q/ts_omp-id.jsonl', { type: 'session', id: 'omp-id', cwd: other });
  const view = page();
  service.loadHistoryData('omp', view);
  await service.deleteHistorySession('omp-id', view);
  assert.equal(view.last().success, true);
  assert.deepEqual(selected, [target]);
  assert.ok(fs.existsSync(extra));
});

it('preserves same-ID annotations in Q, on another provider and in legacy shared storage', async () => {
  const favorites = fileAt('.codemoss/favorites.json', { abc: { favoritedAt: 1 } });
  const originalBytes = fs.readFileSync(favorites);
  state.set('ccg.historyTitles', { abc: 'legacy' });
  claude('abc');
  claude('abc', other);
  codex('sessions/abc', 'abc', project);
  const p = project;
  const pView = page();
  const qView = page();
  const codexView = page();
  project = other;
  service.loadHistoryData('claude', qView);
  await service.updateHistoryTitle(JSON.stringify({ sessionId: 'abc', title: 'Q' }), qView);
  project = p;
  service.loadHistoryData('codex', codexView);
  await service.updateHistoryTitle(JSON.stringify({ sessionId: 'abc', title: 'Codex P' }), codexView);
  service.loadHistoryData('claude', pView);
  await service.toggleFavoriteSession('abc', pView);
  await service.updateHistoryTitle(JSON.stringify({ sessionId: 'abc', title: 'P' }), pView);
  service.loadHistoryData('claude', pView);
  assert.equal(pView.last().sessions[0].isFavorited, false);
  assert.equal(pView.last().sessions[0].title, 'P');
  await service.deleteHistorySession('abc', pView);
  assert.equal(pView.last().success, true);
  assert.deepEqual(fs.readFileSync(favorites), originalBytes);
  assert.deepEqual(state.get('ccg.historyTitles'), { abc: 'legacy' });
  service.loadHistoryData('codex', codexView);
  assert.equal(codexView.last().sessions[0].title, 'Codex P');
  project = other;
  service.loadHistoryData('claude', qView);
  assert.equal(qView.last().sessions[0].title, 'Q');
  assert.equal(qView.last().sessions[0].isFavorited, true);
});

it('refuses duplicate request IDs even when the replay asks for a different session', async () => {
  const first = claude('first');
  const second = claude('second');
  const view = page();
  service.loadHistoryData('claude', view);
  for (const sessionId of ['first', 'second']) {
    await service.deleteHistorySession(JSON.stringify({ sessionId, provider: 'claude', requestId: 'replay' }), view);
  }
  assert.deepEqual(selected, [first]);
  assert.ok(fs.existsSync(second));
});

it('blocks deletion while locked and when the channel cannot verify an exact writable file', async () => {
  const target = claude('test');
  const view = page();
  service.loadHistoryData('claude', view);
  fs.writeFileSync(target + '.lock', '');
  await service.deleteHistorySession('test', view);
  assert.equal(view.last().success, false);
  const grok = fileAt(path.join('.grok/sessions', encodeURIComponent(project), 'test', 'summary.json'),
    { title: 'Different channel' });
  service.loadHistoryData('grok', view);
  await service.deleteHistorySession(JSON.stringify({ provider: 'grok', requestId: 'g', sessionId: 'test' }), view);
  assert.equal(view.last().success, false);
  assert.equal(view.last().error, 'readOnly');
  assert.ok(fs.existsSync(grok));
  assert.ok(fs.existsSync(target));
});

it('listing Codex must not delete same-ID cache data in another workspace', () => {
  const otherKey = sanitizeProjectPath(other) + '::same';
  state.set('ccg.codexHistoryCache', { [otherKey]: { messages: [] } });
  fileAt(path.join('.grok/sessions', encodeURIComponent(project), 'same', 'summary.json'), { title: 'Grok' });
  service.loadHistoryData('codex', page());
  assert.deepEqual(state.get('ccg.codexHistoryCache'), { [otherKey]: { messages: [] } });
});

it('persists a chat rename before opening history and ignores a stale same-ID list from another channel', async () => {
  const view = page();
  claude('shared');
  codex('sessions/shared', 'shared', project);
  service.recordSessionId('shared', view, 'claude');
  await service.updateHistoryTitle(JSON.stringify({ sessionId: 'shared', provider: 'claude', customTitle: 'Claude chat' }), view);
  assert.equal(view.last().success, true);
  reloadHistoryService();
  service.loadHistoryData('claude', view);
  assert.equal(view.last().sessions[0].title, 'Claude chat');
  const stale = view.last().listId;
  service.recordSessionId('shared', view, 'codex');
  await service.updateHistoryTitle(JSON.stringify({ sessionId: 'shared', provider: 'codex', customTitle: 'Codex chat' }), view);
  assert.equal(view.last().success, true);
  await service.updateHistoryTitle(JSON.stringify({ sessionId: 'shared', provider: 'claude', customTitle: 'wrong' }), view);
  assert.equal(view.last().success, false);
  service.loadHistoryData('codex', view);
  await service.updateHistoryTitle(JSON.stringify({ sessionId: 'shared', provider: 'codex', listId: stale, customTitle: 'stale' }), view);
  assert.equal(view.last().success, false);
  reloadHistoryService();
  service.loadHistoryData('codex', view);
  assert.equal(view.last().sessions[0].title, 'Codex chat');
  service.loadHistoryData('claude', view);
  assert.equal(view.last().sessions[0].title, 'Claude chat');
});

it('keeps colliding legacy Codex caches intact but never restores deleted history from them', async () => {
  const p = path.join(home, 'a_b');
  const q = path.join(home, 'a-b');
  for (const dir of [p, q]) fs.mkdirSync(dir);
  assert.equal(sanitizeProjectPath(p), sanitizeProjectPath(q));
  const legacyKey = sanitizeProjectPath(p) + '::sid';
  const legacy = { messages: [{ type: 'user', content: 'legacy' }], updatedAt: '2026-01-01T00:00:00Z' };
  const originalLegacy = structuredClone(legacy);
  state.set('ccg.codexHistoryCache', { [legacyKey]: originalLegacy });
  const view = page();
  project = q;
  service.appendCodexHistoryMessage('sid', 'user', 'Q chat');
  service.loadHistoryData('codex', view);
  assert.equal(view.last().sessions[0].title, 'Q chat');
  const preserved = structuredClone(state.get('ccg.codexHistoryCache'));
  project = p;
  const target = codex('sessions/one', 'sid', p);
  service.appendCodexHistoryMessage('sid', 'user', 'P chat');
  service.loadHistoryData('codex', view);
  assert.equal(view.last().sessions[0].title, 'P chat');
  await service.deleteHistorySession(JSON.stringify({
    sessionId: 'sid', provider: 'codex', listId: view.last().listId, requestId: 'delete-p',
  }), view);
  assert.deepEqual(selected, [target]);
  assert.deepEqual(state.get('ccg.codexHistoryCache'), preserved);
  assert.deepEqual(originalLegacy, legacy);
  reloadHistoryService();
  service.loadHistoryData('codex', view);
  assert.deepEqual(view.last().sessions, []);
  service.loadSession('sid', 'codex', view);
  assert.deepEqual(view.last(), []);
  project = q;
  service.loadHistoryData('codex', view);
  assert.equal(view.last().sessions[0].title, 'Q chat');
});
