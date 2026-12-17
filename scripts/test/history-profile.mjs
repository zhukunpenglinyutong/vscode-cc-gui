// Offline only. Git commands act on a newly-created synthetic P, never on the extension checkout.
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { seedSession } from './repair-profile.mjs';

const blue = 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAQklEQVR4nO3OQQ0AIAwAsSlBLHYxgQuOR5MK6Kx9vjL5QEhISKgeCAkJCdUDISEhoXogJCQkVA+EhISE6oGQkNBjF73348TYDVxRAAAAAElFTkSuQmCC';
const markdown = `# 离线评审

请检查这句话中的日期格式。

重复的段落

重复的段落

![图标](one.png)
![蓝色](two.png)
`;

function claudeHistory(cwd, images, start) {
  const rows = [];
  const add = (type, content) => rows.push({ type, uuid: 'e-' + rows.length, parentUuid: rows.at(-1)?.uuid ?? null,
    timestamp: new Date(start + rows.length * 1000).toISOString(), message: { role: type, content } });
  const file_path = join(cwd, 'one.js');
  for (let n = 1; n <= 72; ++n) {
    const data = images[n - 42];
    add('user', data ? [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } },
      { type: 'text', text: '继续' }] : 'Claude E ' + String(n).padStart(3, '0'));
    // The latest 30 prompts start at 43. The result has to survive its call arriving on an earlier page.
    if (n === 43) add('user', [{ type: 'tool_result', tool_use_id: 'e-cross', content: 'Cross-page read of one.js' }]);
    if (n === 60) {
      for (const i of [1, 2]) {
        const id = 'e-edit-' + i;
        add('assistant', [{ type: 'tool_use', id, name: 'Edit',
          input: { file_path, old_string: 'value = ' + i, new_string: 'value = ' + (i + 1) } }]);
        add('user', [{ type: 'tool_result', tool_use_id: id, content: 'Recorded edit ' + i }]);
      }
    }
    add('assistant', [{ type: 'thinking', thinking: 'Offline step ' + n }, { type: 'text', text: 'Claude answer ' + n }]);
    if (n === 42) add('assistant', [{ type: 'tool_use', id: 'e-cross', name: 'Read', input: { file_path } }]);
  }
  return rows;
}

function seedHistory(env, cwd, linked) {
  const start = Date.now() - 86400000;
  const icon = readFileSync(new URL('../../media/icon.png', import.meta.url), 'base64');
  const file = seedSession(env.HOME, cwd, 'phase-e-claude', claudeHistory(cwd, [icon, blue], start));
  utimesSync(file, start / 1000, start / 1000);
  seedSession(env.HOME, linked, 'phase-e-worktree', 'Claude E worktree');
  const create = (name, data) => writeFileSync(join(cwd, name), data, { flag: 'wx' });
  create('one.png', Buffer.from(icon, 'base64'));
  create('two.png', Buffer.from(blue, 'base64'));
  create('review.md', markdown);
  writeFileSync(join(env.CODEX_HOME, 'phase-e'), '', { flag: 'wx' });
}

export function prepareProject({ root, env }, history = false) {
  const cwd = join(root, 'P');
  const linked = join(root, 'P-worktree');
  const home = join(root, 'home');
  const fresh = path => !lstatSync(path, { throwIfNoEntry: false });
  if (!basename(root).startsWith('ccgui-repair-') || env.HOME !== home || env.USERPROFILE !== home
      || env.CODEX_HOME !== join(home, '.codex') || env.CLAUDE_CONFIG_DIR !== join(home, '.claude')
      || ![cwd, home, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR, join(home, '.claude/projects')]
        .every(path => realpathSync(path) === path)
      || !fresh(join(cwd, '.git')) || !fresh(linked)) throw new Error('Expected a fresh isolated profile');
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args],
    { cwd, env: { ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' } });
  const files = ['one.js', 'two.js', 'three.js'];
  if (history) {
    seedHistory(env, cwd, linked);
    files.push('one.png', 'two.png', 'review.md');
  }
  git('init', '-q');
  git('add', ...files);
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture');
  if (history) {
    git('remote', 'add', 'origin', 'https://example.invalid/offline/review.git');
    git('worktree', 'add', '-q', '--detach', linked, 'HEAD');
  }
  return cwd;
}
