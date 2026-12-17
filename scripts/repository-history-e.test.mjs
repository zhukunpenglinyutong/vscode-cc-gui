import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { loadHost } from './test/load-host.mjs';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

const key = 'ccg.session_git_repository_matching_enabled';
const remote = 'https://reader:very-secret@example.invalid/team/Repo.git?token=not-for-logs';
const repository = (cwd, url = remote) => {
  const git = join(cwd, '.git');
  mkdirSync(git, { recursive: true });
  writeFileSync(join(git, 'config'), '[remote "origin"]\n url = "' + url + '"\n');
  return git;
};

function fixture(t) {
  const { bridge, vscode, root, env, children } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const cwd = join(root, 'P');
  const sibling = join(root, 'Q');
  const git = repository(cwd);
  const linked = join(root, 'linked');
  const admin = join(git, 'worktrees', 'linked');
  mkdirSync(admin, { recursive: true });
  mkdirSync(linked);
  writeFileSync(join(linked, '.git'), 'gitdir: ../P/.git/worktrees/linked\n');
  writeFileSync(join(admin, 'commondir'), '../..\n');
  writeFileSync(join(admin, 'gitdir'), join(linked, '.git') + '\n');
  const configure = enabled => bridge.context.globalState.update(key, enabled);
  const add = (cwd, sessionId, title, count = 1) => {
    const dir = join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(dir, { recursive: true });
    const file = join(dir, sessionId + '.jsonl');
    writeFileSync(file, Array.from({ length: count }, (_, i) => JSON.stringify({
      sessionId, cwd, type: 'user', uuid: 'row-' + i, parentUuid: i > 0 ? 'row-' + (i - 1) : null,
      message: { role: 'user', content: title + i },
    })).join('\n'));
    return file;
  };
  return { bridge, cwd, sibling, linked, configure, add, root, children };
}

test('repository discovery is opt-in, keeps sibling worktrees out of mutations and verifies each read', async t => {
  const { bridge, cwd, sibling, linked, configure, add, children } = fixture(t);
  repository(sibling, 'git@example.invalid:team/Other.git');
  const file = add(linked, 'other-repo', 'Worktree ', 101);
  add(sibling, 'unrelated', 'Unrelated');
  add(linked, 'demo-target', 'Collision');
  const before = readFileSync(file);
  const page = openPage(bridge);
  await page.reload();
  const original = page.binding();
  const list = async () => {
    assert.ok(await page.send('load_history_data', 'claude'));
    return JSON.parse(page.messages.findLast(m => m.type === 'history_data').content);
  };
  assert.ok((await list()).sessions.every(row => !row.requiresCwdConfirmation));
  await configure(true);
  const { sessions, listId } = await list();
  assert.deepEqual(sessions.filter(row => row.requiresCwdConfirmation).map(row => row.sessionId), ['other-repo']);
  const request = { requestId: 'view', sessionId: 'other-repo', provider: 'claude', cwd: linked };
  const read = (extra = {}) => page.send('read_repository_history', { ...request, ...extra });
  const last = () => page.messages.findLast(m => m.type === 'repository_history_page');
  assert.equal(await read({ cwd }), false);
  assert.equal(await read({ cursor: 'spoofed' }), false);
  assert.equal(await read(), true);
  assert.equal(last().rows.at(-1).content, 'Worktree 100');
  assert.ok(last().cursor);
  assert.equal(await read({ requestId: 'earlier', cursor: last().cursor }), true);
  assert.equal(last().rows[0].content, 'Worktree 0');
  assert.equal(last().cursor, null);
  assert.equal(await page.send('load_session', { ...request, transitionToken: 'refuse' }), false);
  assert.equal(await page.send('update_title', { ...request, listId, title: 'unsafe' }), false);
  await page.send('delete_history_session', { ...request, listId });
  assert.ok(existsSync(file));
  assert.equal(page.binding(), original);
  assert.equal(children.length, 0);
  assert.deepEqual(readFileSync(file), before);
  await configure(false);
  assert.equal(await read(), false);
  await configure(true);
  repository(cwd, 'https://example.invalid/team/different');
  assert.equal(await read(), false);
  repository(cwd);
  writeFileSync(file, before + '\n{}');
  assert.equal(await read(), false);
  assert.doesNotMatch(JSON.stringify(page.messages), /very-secret|not-for-logs|Unrelated|Collision/);
});

test('Codex only annotates original-directory rows and keeps expanded native results out of resume evidence', async t => {
  const { cwd, sibling, linked } = fixture(t);
  const { CodexHistory } = loadHost('src/bridge/services/CodexHistory.ts');
  const messages = [];
  const webview = { postMessage: message => messages.push(message) };
  const binding = { provider: 'codex', page: { view: webview }, cwd, workspace: cwd };
  const calls = [];
  const rows = [{ id: 'here', cwd }, { id: 'there', cwd: linked, path: 'do-not-send' }, { id: 'other', cwd: sibling }];
  const service = new CodexHistory(async (_, method, data) => {
    calls.push([method, data]);
    return { data: rows, nextCursor: null };
  }, undefined, () => true, () => id => ({ name: 'manual-' + id, hasCustomTitle: true, isFavorited: true }));
  const send = (event, payload) => service.handle({ webview, event, content: JSON.stringify(payload) }, binding);
  assert.ok(await send('codex_native_list_threads', { requestId: 'first' }));
  const page = JSON.parse(messages.at(-1).args[0]);
  assert.deepEqual(page.data.map(row => row.id), ['here', 'there']);
  assert.equal(page.data[0].name, 'manual-here');
  assert.equal(page.data[0].isFavorited, true);
  assert.equal(page.data[1].requiresCwdConfirmation, true);
  assert.equal(page.data[1].name, 'there');
  assert.equal(service.listed(binding, 'there'), undefined);
  assert.equal(service.listed(binding, 'here').cwd, cwd);
  assert.equal(await service.read(binding, 'there'), undefined);
  assert.equal(await send('codex_native_read_thread', { requestId: 'forged', threadId: 'there' }), false);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1].params.projectPath, []);
  assert.doesNotMatch(JSON.stringify(messages), /very-secret|do-not-send|not-for-logs/);
});

test('remote identity ignores transport credentials and preserves repository, host, port and user-home boundaries', t => {
  const { cwd, sibling, root } = fixture(t);
  const { remoteIdentity, repositoryMatcher } = loadHost('src/bridge/services/GitRepository.ts');
  for (const value of [remote, 'ssh://git@example.invalid:22/team/Repo.git/', 'git@example.invalid:team/Repo.git',
    'git://example.invalid:9418/team/Repo', 'https://example.invalid/team/Repo#secret']) {
    assert.equal(remoteIdentity(value), 'example.invalid/team/Repo');
  }
  assert.equal(remoteIdentity('git@GitHub.com:Org/Repo.git'), 'github.com/org/repo');
  assert.equal(remoteIdentity('ssh://git@example.invalid:2222/team/Repo'), 'example.invalid:2222/team/Repo');
  for (const value of ['file:///root', 'https://example.invalid/a/../Repo', 'https://git.invalid/%2e%2e/team',
    'https://git.invalid/team%2Frepo', 'C:/local', '/local/project']) assert.equal(remoteIdentity(value), undefined);
  const config = join(repository(sibling), 'config');
  writeFileSync(config, '[remote "upstream"]\nurl = git@example.invalid:team/Repo.git\n');
  assert.equal(repositoryMatcher(cwd)(sibling), sibling);
  writeFileSync(config, readFileSync(config) + '[remote "origin"]\nurl = https://example.invalid/team/repo.git\n');
  assert.equal(repositoryMatcher(cwd)(sibling), undefined);
  repository(process.env.HOME);
  const child = join(process.env.HOME, 'work');
  mkdirSync(child);
  assert.equal(repositoryMatcher(cwd)(child), undefined);
  const alias = join(root, 'alias');
  mkdirSync(alias);
  symlinkSync(join(cwd, '.git'), join(alias, '.git'));
  assert.equal(repositoryMatcher(cwd)(alias), undefined);
});

test('Codex sibling preview only relays verified text and rejects stale lists and wrong worktrees', async t => {
  const { bridge, cwd, linked } = fixture(t);
  const page = openPage(bridge);
  await page.reload();
  assert.ok(await page.send('create_new_session', { provider: 'codex', transitionToken: 'switch' }));
  const binding = page.binding();
  const sessionId = 'remote-id';
  const thread = { id: sessionId, cwd: linked };
  let result;
  const { readNativeHistoryPage } = await import('../ai-bridge/services/codex/codex-native-history.js');
  const response = await readNativeHistoryPage(async method => method === 'thread/read' ? { thread }
    : { data: [{ id: 'turn', status: 'completed', items: [
      { type: 'commandExecution', id: 'cmd', command: 'sensitive-tool', status: 'completed' },
      { type: 'agentMessage', id: 'r', text: 'Visible' },
    ] }], nextCursor: null }, { threadId: sessionId });
  bridge._codexHistory.call = async (owner, method) => {
    assert.equal(owner, binding);
    if (method === 'codex.listThreads') return { data: [thread], nextCursor: null };
    assert.equal(method, 'codex.readHistoryPage');
    return result;
  };
  const set = value => page.send('set_session_git_repository_matching_enabled', { sessionGitRepositoryMatchingEnabled: value });
  assert.ok(await set(true));
  const list = () => page.send('codex_native_list_threads', { requestId: 'list' });
  assert.ok(await list());
  const request = { provider: 'codex', sessionId, cwd: linked, requestId: 'view' };
  const read = () => page.send('read_repository_history', request);
  result = { ...response, thread: { ...thread, cwd } };
  assert.equal(await read(), false);
  result = response;
  assert.equal(await read(), true);
  const previews = () => page.messages.filter(m => m.type === 'repository_history_page');
  assert.deepEqual(previews()[0].rows, [{ type: 'assistant', content: 'Visible' }]);
  let resolve;
  result = new Promise(done => { resolve = done; });
  const pending = read();
  assert.ok(await list());
  resolve(response);
  assert.equal(await pending, false);
  assert.equal(previews().length, 1);
  assert.equal(await page.send('load_session', { ...request, transitionToken: 'deny' }), false);
  assert.equal(page.binding(), binding);
  assert.ok(await set(false));
  assert.equal(await read(), false);
});
