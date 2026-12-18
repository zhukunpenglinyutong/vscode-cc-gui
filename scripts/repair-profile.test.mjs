import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { repairProfile } from './test/repair-profile.mjs';
import { loadHost } from './test/load-host.mjs';

test('isolated VS Code profile contains two independent projects and disposable settings', () => {
  const { root, env, history, codeArgs } = repairProfile();
  try {
    for (const target of [env.HOME, env.USERPROFILE, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR,
      env.TMPDIR, ...history, join(root, 'P'), join(root, 'Q'), join(root, 'extensions'), join(root, 'data')]) {
      assert.ok(realpathSync(target).startsWith(root + sep));
    }
    assert.ok(codeArgs.includes('--use-inmemory-secretstorage'));
    assert.ok(codeArgs.includes(join(root, 'data')));
    assert.ok(codeArgs.includes(join(root, 'extensions')));
    assert.equal(env.CLAUDE_CONFIG_DIR, join(env.HOME, '.claude'));
    assert.equal(env.CODEX_HOME, join(env.HOME, '.codex'));
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    const [p, q, ref] = history.map(file => JSON.parse(readFileSync(file, 'utf8')));
    assert.equal(p.sessionId, q.sessionId);
    assert.notEqual(p.cwd, q.cwd);
    assert.ok(ref.message.content.includes(p.sessionId));
    const { sanitizeProjectPath } = loadHost('src/bridge/services/historyEntrypoint.ts', {});
    assert.ok(history[0].includes(sanitizeProjectPath(p.cwd)));
    const settings = JSON.parse(readFileSync(join(env.HOME, '.codemoss/config.json'), 'utf8'));
    assert.equal(settings.claude.providers.demo.name, 'Demo Claude');
    assert.equal(settings.codex.providers.demo.name, 'Demo Codex');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('sample data can be loaded, changed and reloaded through the real stores', async () => {
  const { root, env, history } = repairProfile();
  const saved = { ...process.env };
  Object.assign(process.env, env);
  try {
    for (const target of [homedir(), process.env.USERPROFILE, process.env.CLAUDE_CONFIG_DIR, process.env.CODEX_HOME]) {
      assert.ok(realpathSync(target).startsWith(root + sep));
    }
    const { HistoryService } = loadHost('src/bridge/services/HistoryService.ts');
    const { ProviderStore } = loadHost('src/bridge/services/ProviderStore.ts');
    const context = { globalState: { get: (_, fallback) => fallback, update: async () => {} } };
    const service = new HistoryService(context, { appendLine() {} }, () => {}, () => join(root, 'P'), () => false);
    const replies = [];
    const page = { postMessage: msg => replies.push(JSON.parse(msg.content)) };
    service.loadHistoryData('claude', page);
    const ids = () => replies.at(-1).sessions.map(item => item.sessionId).sort();
    assert.deepEqual(ids(), ['demo-reference', 'demo-target']);
    const other = history.slice(1).map(file => readFileSync(file));
    await service.deleteHistorySession('demo-target', page);
    assert.equal(replies.at(-1).success, true);
    assert.deepEqual(history.slice(1).map(file => readFileSync(file)), other);
    service.loadHistoryData('claude', page);
    assert.deepEqual(ids(), ['demo-reference']);
    const store = new ProviderStore(context);
    for (const [kind, id] of [['claude', '__cli_login__'], ['codex', '__codex_cli_login__']]) {
      store.apply(kind, { action: 'switch', id: 'demo' });
      store.apply(kind, { action: 'switch', id });
    }
    for (const [file, field] of [['.claude/settings.json', 'KEEP_ME'], ['.codex/config.toml', 'keep_me']]) {
      const settings = readFileSync(join(env.HOME, file), 'utf8');
      assert.ok(settings.includes(field));
      assert.ok(!settings.includes('example.invalid'));
    }
  } finally {
    for (const key of Object.keys(env)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    rmSync(root, { recursive: true, force: true });
  }
});
