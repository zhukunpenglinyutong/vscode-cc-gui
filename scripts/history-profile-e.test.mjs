import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { prepareProject } from './test/history-profile.mjs';
import historyPeer from './test/native-history.cjs';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

async function verifySibling(page, provider, cwd) {
  const set = value => page.send('set_session_git_repository_matching_enabled',
    { sessionGitRepositoryMatchingEnabled: value });
  const binding = page.binding();
  assert.ok(await set(true));
  assert.ok(await page.send('load_history_data', provider));
  const { sessions } = JSON.parse(page.messages.findLast(m => m.type === 'history_data').content);
  const linked = sessions.filter(row => row.requiresCwdConfirmation);
  const sessionId = provider === 'codex' ? 'phase-e-worktree-codex' : 'phase-e-worktree';
  assert.deepEqual(linked.map(row => row.sessionId), [sessionId]);
  assert.equal(linked[0].cwd, cwd);
  const read = () => page.send('read_repository_history', { provider, sessionId, cwd, requestId: 'sibling' });
  assert.ok(await read());
  const { rows } = page.messages.findLast(m => m.type === 'repository_history_page');
  assert.match(rows[0].content, /E worktree/);
  assert.equal(page.binding(), binding);
  assert.ok(await set(false));
  assert.equal(await read(), false);
}

async function readPages(page, provider) {
  const target = { provider, sessionId: 'phase-e-' + provider };
  assert.ok(await page.send('load_session', { ...target, transitionToken: 'load' }));
  const info = page.messages.findLast(m => m.type === 'history_window').info;
  assert.equal(info.totalTurns, 72);
  assert.equal(info.fromTurn, 42);
  const recent = JSON.parse(page.messages.findLast(m => m.name === 'updateMessages').args[0]);
  for (const event of ['history_dom_committed', 'history_render_complete']) {
    assert.ok(await page.send(event, { ...target, pageId: info.pageId }));
  }
  assert.ok(await page.send('load_' + provider + '_history_page', { ...target, beforeTurn: 42, requestId: 'earlier' }));
  const earlier = JSON.parse(page.messages.filter(m => m.type === 'history_part').map(m => m.chunk).join(''));
  return { recent, earlier };
}

for (const provider of ['claude', 'codex']) {
  test(provider + ' E preview separates adjacent image prompts across a page, including replay-only tools', async t => {
    const host = activatePreview(t, process.env.CCGUI_PACKAGED);
    const cwd = prepareProject(host, true);
    host.vscode.workspace.isTrusted = true;
    const page = openPage(host.bridge);
    await page.reload();
    if (provider === 'codex') {
      assert.ok(await page.send('create_new_session', { provider, transitionToken: 'choose' }));
    }
    assert.ok(await page.send('load_history_data', provider));
    const { sessions } = JSON.parse(page.messages.findLast(m => m.type === 'history_data').content);
    assert.ok(sessions.some(row => row.sessionId === 'phase-e-' + provider));
    assert.ok(sessions.every(row => !row.requiresCwdConfirmation));
    assert.doesNotMatch(JSON.stringify(sessions), /worktree|Q private|Q target/);
    await verifySibling(page, provider, join(host.root, 'P-worktree'));
    const { recent, earlier } = await readPages(page, provider);
    const image = rows => {
      const prompts = rows.filter(row => row.type === 'user' && row.content === '继续');
      assert.equal(prompts.length, 1);
      return prompts[0].raw.message.content.find(block => block.type === 'image').source.data;
    };
    assert.ok(image(earlier) === readFileSync(join(cwd, 'one.png'), 'base64'));
    assert.ok(image(recent) === readFileSync(join(cwd, 'two.png'), 'base64'));
    assert.notEqual(image(earlier), image(recent));
    assert.match(recent.at(-1).content, /answer 72/);
    if (provider === 'claude') {
      assert.ok(JSON.stringify(earlier).includes('"id":"e-cross"'));
      assert.ok(JSON.stringify(recent).includes('"tool_use_id":"e-cross"'));
      assert.ok(JSON.stringify(recent).includes('e-edit-2'));
    } else {
      assert.ok(JSON.stringify(earlier).includes('replay-42'));
      assert.ok(JSON.stringify(recent).includes('replay-43'));
    }
    assert.match(readFileSync(join(cwd, 'one.js'), 'utf8'), /value = 1/);
  });
}

test('E profile protects previous roots and supplies manual delay, worktree and review fixtures', t => {
  const host = activatePreview(t, process.env.CCGUI_PACKAGED, true);
  const { root, env } = host;
  assert.throws(() => prepareProject({ root, env: { ...env, HOME: join(root, 'Q') } }, true));
  assert.ok(!existsSync(join(root, 'P', '.git')));
  const cwd = prepareProject(host, true);
  const comment = join(cwd, 'review.md');
  assert.match(readFileSync(comment, 'utf8'), /日期格式/);
  assert.match(readFileSync(join(root, 'P-worktree', '.git'), 'utf8'), /gitdir: .*P\/.git\/worktrees/);
  assert.match(readFileSync(join(cwd, '.git/config'), 'utf8'), /example\.invalid\/offline\/review\.git/);
  writeFileSync(comment, 'My draft');
  assert.throws(() => prepareProject(host, true));
  assert.equal(readFileSync(comment, 'utf8'), 'My draft');
  const peer = historyPeer(env.HOME, cwd);
  peer.handle('thread/read', { threadId: 'phase-e-worktree-codex', includeTurns: true }, ({ thread }) => {
    assert.equal(thread.cwd, join(root, 'P-worktree'));
    assert.ok(thread.turns.length > 0);
  });
  const pages = [];
  const read = () => peer.handle('thread/turns/list', { threadId: 'phase-e-codex' }, value => pages.push(value));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const marker = join(cwd, 'delay-history');
  writeFileSync(marker, '');
  read();
  t.mock.timers.tick(7999);
  assert.equal(pages.length, 0);
  unlinkSync(marker);
  read();
  assert.equal(pages.length, 1);
  assert.ok(pages[0].nextCursor);
  t.mock.timers.tick(1);
  assert.equal(pages.length, 2);
  assert.deepEqual(pages[0], pages[1]);
});
