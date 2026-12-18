import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHost } from './test/load-host.mjs';

test('F1 routes nine CLI tools with explicit controls, without a Claude fallback', () => {
  const tools = loadHost('src/cli/cliTools.ts');
  assert.equal(tools.CLI_TOOL_DEFINITIONS.length, 9);
  assert.deepEqual(tools.CLI_TOOL_DEFINITIONS.filter(t => t.runtime === 'daemon').map(t => t.id).sort(), ['gemini','grok','zcode']);
  assert.deepEqual(tools.CLI_TOOL_DEFINITIONS.filter(t => t.quota).map(t => t.id).sort(), ['gemini','grok','omp']);
  for (const tool of tools.CLI_TOOL_DEFINITIONS) {
    assert.equal(tools.hasLocalHistorySupport(tool.id), true);
    assert.ok(tool.attachments && tool.approval);
  }
  assert.equal(tools.isRuntimeProvider('agy'), false);
  assert.equal(tools.hasLocalHistorySupport('unknown'), false);
});

test('F1 verified executable with spaces, no shell expansion or diagnostic disclosure', async t => {
  const { probeCli } = loadHost('src/cli/cliProbe.ts');
  const dir = mkdtempSync(join(tmpdir(), 'cli probe 测试 '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bin = join(dir, 'mcode');
  const marker = join(dir, 'args');
  process.env.MCODE_BIN = bin;
  t.after(() => { delete process.env.MCODE_BIN; });
  const probe = () => probeCli('minimax',process.execPath,process.cwd());
  assert.equal((await probe()).installed, false);
  writeFileSync(bin, '#!/bin/sh\necho "$@" > "' + marker + '"\necho "mcode 0.7.3"\n');
  chmodSync(bin, 0o700);
  const status = await probe();
  assert.equal(status.path, bin);
  assert.equal(status.version, '0.7.3');
  assert.equal(readFileSync(marker,'utf8').trim(), '--version');
  writeFileSync(bin, '#!/bin/sh\necho secret >&2\nexit 1\n');
  const failed = await probe();
  assert.equal(failed.installed, false);
  assert.doesNotMatch(JSON.stringify(failed), /secret/);
});

test('F1 catalog accepts tagged models and rejects cross-provider or forged diagnostics', () => {
  const { cliCatalog } = loadHost('src/bridge/handlers/CliModelsHandler.ts');
  const payload = { provider: 'opencode', success: true, models: [{id:'ollama/qwen3.6:35b'}, {id:'--help'}], secret: 'hidden' };
  const result = cliCatalog('opencode', JSON.stringify(payload));
  assert.deepEqual(result.models.map(m => m.id), ['ollama/qwen3.6:35b']);
  assert.equal(result.secret, undefined);
  assert.equal(cliCatalog('pi', JSON.stringify(payload)), undefined);
  assert.equal(cliCatalog('pi', '{'), undefined);
});
