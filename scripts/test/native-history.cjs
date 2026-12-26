// Isolated, development-only history peer. It returns recorded items, never executes them.
const { randomUUID } = require('node:crypto');
const { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } = require('node:fs');
const { basename, join } = require('node:path');

const message = (id, text) => ({ type: 'agentMessage', id, text });
const prompt = text => ({ id: 'prompt', type: 'userMessage', content: [{ type: 'text', text }] });
const turn = (id, ...items) => ({ id, items, itemsView: 'full', status: 'completed' });

function addLongHistory(data, cwd, updatedAt) {
  const turns = Array.from({ length: 72 }, (_, i) => {
    const n = i + 1;
    const image = n === 42 || n === 43;
    const input = prompt(image ? '继续' : 'Codex E ' + String(n).padStart(3, '0'));
    input.id = 'input-' + n;
    if (image) input.content.unshift({ type: 'localImage', path: join(cwd, n === 42 ? 'one.png' : 'two.png') });
    const item = turn('turn-' + n, input, { type: 'reasoning', id: 'r-' + n, summary: ['Offline step ' + n] });
    if (image) item.items.push({ type: 'commandExecution', id: 'cmd-' + n, command: 'echo replay-' + n,
      aggregatedOutput: 'replay-' + n, status: 'completed' });
    item.items.push(message('a-' + n, 'Codex answer ' + n));
    item.startedAt = updatedAt / 1000 - (72 - n);
    return item;
  });
  data.set('phase-e-codex', { name: 'Codex E 72', updatedAt, turns });
  data.set('phase-e-worktree-codex', { name: 'Codex E worktree', cwd: join(cwd, '../P-worktree'),
    turns: [turn('linked', prompt('Codex E worktree'), message('reply', 'Read-only sibling history'))] });
}

module.exports = function historyPeer(home, cwd) {
  const dir = join(home, '.codex', 'demo-turns');
  if (!process.env.CCGUI_OFFLINE_PREVIEW || !basename(join(home, '..')).startsWith('ccgui-repair-')
      || cwd !== join(home, '../P') || realpathSync(join(home, '.codex')) !== join(home, '.codex')) {
    throw new Error('Expected the isolated preview profile');
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const check = () => {
    if (realpathSync(dir) !== dir) throw new Error('Invalid test directory');
  };
  const root = 'codex-demo', child = 'codex-child', archive = 'codex-archive';
  const records = () => {
    check();
    const data = new Map([
      [root, { name: 'Codex P target', turns: [turn('t1', prompt('Offline history'),
        { type: 'commandExecution', id: 'example', command: 'echo replay-only', aggregatedOutput: 'replay-only', status: 'completed' },
        { type: 'collabAgentToolCall', id: 'spawn', tool: 'spawnAgent', receiverThreadIds: [child],
          prompt: 'Summarize the fixture', status: 'completed' }, message('reply', 'Codex P result'))] }],
      [child, { name: 'Codex child', parentThreadId: root, turns: [
        turn('t2', prompt('Summarize the fixture'), message('summary', 'Offline child complete'))] }],
      [archive, { name: 'Codex archive', archived: true, turns: [
        turn('t3', prompt('Archived prompt'), message('archived-reply', 'Archived read-only result'))] }],
    ]);
    const marker = lstatSync(join(home, '.codex', 'phase-e'), { throwIfNoEntry: false });
    if (marker?.isFile()) addLongHistory(data, cwd, marker.mtimeMs - 86400000);
    for (const name of readdirSync(dir)) {
      if (!/^[a-f\d-]{36}\.json$/.test(name)) continue;
      const file = join(dir, name);
      const stat = lstatSync(file);
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2_000_000) continue;
      const { threadId, saved, updatedAt } = JSON.parse(readFileSync(file, 'utf8'));
      if (!data.has(threadId)) data.set(threadId, { name: 'Codex ' + threadId.slice(0, 8), turns: [] });
      const record = data.get(threadId);
      record.turns.push({ ...saved, startedAt: updatedAt / 1000 });
      record.updatedAt = Math.max(updatedAt, record.updatedAt || 0);
    }
    return [...data.entries()].map(([id, entry]) => ({
      cwd, id, model: 'gpt-5.4', updatedAt: 1700000000, status: { type: 'idle' }, ...entry,
      turns: entry.turns.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0)),
    }));
  };
  let pending;
  return {
    handle(method, params, result) {
      if (method === 'thread/list') {
        // Every live list must walk an empty project-filtered page.
        if (!params.archived && !params.cursor) {
          result({ data: [{ id: 'other', cwd: join(home, '../Q'), name: 'Codex Q private' }], nextCursor: 'live' });
        } else {
          result({ data: records().filter(row => !row.parentThreadId && !!row.archived === !!params.archived)
            .map(({ turns, ...row }) => row), nextCursor: null });
        }
        return true;
      }
      if (method !== 'thread/read' && method !== 'thread/turns/list') return false;
      const thread = records().find(row => row.id === params.threadId);
      if (method === 'thread/read') result({ thread: thread && { ...thread, turns: params.includeTurns ? thread.turns : [] } });
      else if (thread?.id === 'phase-e-codex') {
        const offset = Number(params.cursor ?? 0);
        const end = offset + Math.min(24, params.limit ?? 24);
        const page = { data: thread.turns.reverse().slice(offset, end),
          nextCursor: end < thread.turns.length ? String(end) : null };
        if (!offset && lstatSync(join(cwd, 'delay-history'), { throwIfNoEntry: false })?.isFile()) {
          setTimeout(() => result(page), 8000);
        } else result(page);
      } else result({ data: thread?.turns.reverse() ?? [], nextCursor: null });
      return true;
    },
    begin(threadId, id, text) { pending = { threadId, id, text }; },
    complete(text, status, inserted) {
      if (!pending) return;
      const { threadId, id, text: input } = pending;
      pending = undefined;
      const saved = { ...turn(id, prompt(input)), status };
      if (inserted) saved.items.push(inserted);
      if (text) saved.items.push(message('reply', text));
      check();
      const path = join(dir, randomUUID());
      writeFileSync(path, JSON.stringify({ threadId, saved, updatedAt: Date.now() }), { flag: 'wx', mode: 0o600 });
      renameSync(path, path + '.json');
    },
  };
};
