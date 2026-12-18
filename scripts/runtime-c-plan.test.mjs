import assert from 'node:assert/strict';
import { linkSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sessionProfile } from './test/session-profile.mjs';

test('Claude plan hook only auto-approves a regular, unaliased PLAN.md at the real working root', async t => {
  const { root, env } = sessionProfile({ preview: true });
  const cwd = join(root, 'P');
  const sibling = cwd + '-other';
  const ipc = join(root, 'permissions');
  const previous = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, previous);
    rmSync(root, { recursive: true, force: true });
  });
  for (const dir of [sibling, ipc, join(cwd, 'nested')]) mkdirSync(dir, { mode: 0o700 });
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, env, { CLAUDE_PERMISSION_DIR: ipc, IDEA_PROJECT_PATH: cwd });
  const { createPreToolUseHook } = await import('../ai-bridge/services/claude/permission-mode.js');
  const hook = createPreToolUseHook('plan', cwd);
  const file = join(cwd, 'PLAN.md');
  const other = join(sibling, 'PLAN.md');
  writeFileSync(other, 'unchanged');
  async function check(toolName, input, automatic) {
    let requests = 0;
    const timer = setInterval(() => {
      for (const name of readdirSync(ipc)) {
        if (!name.startsWith('request-')) continue;
        const path = join(ipc, name);
        requests++;
        unlinkSync(path);
        writeFileSync(join(ipc, name.replace(/^request-/, 'response-')), '{"allow":false}', { flag: 'wx' });
      }
    }, 10);
    try {
      const result = await hook({ tool_name: toolName, tool_input: input });
      assert.equal(result.hookSpecificOutput.permissionDecision, automatic ? 'allow' : 'deny');
      assert.equal(requests, automatic ? 0 : 1);
      assert.equal(readFileSync(other, 'utf8'), 'unchanged');
    } finally {
      clearInterval(timer);
    }
  }
  await check('Write', { file_path: 'PLAN.md' }, true);
  writeFileSync(file, 'safe');
  await check('Edit', { file_path: file }, true);
  for (const path of [other, cwd + '/../P-other/PLAN.md', join(cwd, 'nested', 'PLAN.md')]) {
    await check('Write', { file_path: path }, false);
  }
  await check('MultiEdit', { file_path: other, edits: [{ file_path: file }] }, false);
  await check('Edit', { file_path: file, path: other }, false);
  unlinkSync(file);
  linkSync(other, file);
  await check('Edit', { file_path: file }, false);
  unlinkSync(file);
  symlinkSync(other, file);
  await check('Edit', { file_path: file }, false);
});
