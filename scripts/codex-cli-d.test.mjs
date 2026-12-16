import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolveCodexCli } from '../ai-bridge/services/codex/codex-cli-resolver.js';
import { probeCodexCli } from '../ai-bridge/services/codex/codex-cli-probe.js';
import { loadHost } from './test/load-host.mjs';

test('Codex resolves a CLI without an SDK and distinguishes missing, old and broken binaries', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'cli-d-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { probeCodex } = loadHost('src/codexCliIntegrity.ts');
  const cli = join(dir, 'codex');
  const probe = () => probeCodex(process.cwd(), process.execPath, {
    HOME: dir, USERPROFILE: dir, CODEX_HOME: join(dir, '.codex'), CODEX_BIN: cli, PATH: process.env.PATH,
  });
  assert.equal((await probe()).status, 'missing');
  writeFileSync(cli, '#!/bin/sh\necho secret >&2\nexit 1\n', { mode: 0o700 });
  assert.equal((await probe()).status, 'failed');
  if (process.platform !== 'win32') {
    writeFileSync(cli, '#!/bin/sh\necho codex-cli 0.145.0\n');
    assert.equal((await probe()).status, 'old');
    writeFileSync(cli, '#!/bin/sh\necho codex-cli 0.163.0\n');
    assert.deepEqual(await probe(), { status: 'ready', version: '0.163.0', command: [cli] });
  }
  const legacy = join(dir, '.codemoss/dependencies/codex-sdk/node_modules/@openai/codex/bin');
  mkdirSync(legacy, { recursive: true });
  const launcher = join(legacy, 'codex.js');
  const source = "console.log('codex-cli 0.146.0')";
  writeFileSync(launcher, source);
  const result = probeCodexCli({ resolve: () => resolveCodexCli({
    depsRoot: join(dir, '.codemoss/dependencies/codex-sdk/node_modules'),
    nodePath: process.execPath, discoverCliCandidates: () => [], env: {},
  }) });
  assert.deepEqual(result, {path: launcher, versionLine: 'codex-cli 0.146.0'});
  assert.equal(readFileSync(launcher, 'utf8'), source);
});
