import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolveCodexCli } from '../ai-bridge/services/codex/codex-cli-resolver.js';
import { probeCodexCli } from '../ai-bridge/services/codex/codex-cli-probe.js';
import { loadHost } from './test/load-host.mjs';
import { repairProfile } from './test/repair-profile.mjs';

test('Codex chooses the first compatible CLI and keeps the first old version if none qualify', () => {
  const asked = [];
  const versions = new Map([
    ['old', 'codex-cli 0.142.3'], ['invalid', 'codex-cli unknown'], ['older', 'codex-cli 0.100.1'],
    ['broken', null], ['new', 'notice\r\ncodex-cli 0.146.0\r\n'], ['another', 'codex-cli 0.179.0'],
  ]);
  const run = (...paths) => probeCodexCli({
    resolve: () => ({ candidates: paths.map(path => ({ command: [path] })) }),
    readVersion: ([path]) => { asked.push(path); return versions.get(path); },
  });
  assert.deepEqual(run('old', 'invalid', 'broken', 'new', 'another'), { path: 'new', versionLine: 'codex-cli 0.146.0' });
  assert.deepEqual(asked, ['old', 'invalid', 'broken', 'new']);
  assert.deepEqual(run('invalid', 'old', 'broken', 'older'), { path: 'old', versionLine: 'codex-cli 0.142.3' });
  assert.equal(run('invalid', 'broken'), null);
});

test('host uses a later npm install unless the user pinned an older CLI', { skip: process.platform === 'win32' }, async t => {
  const { root, env } = repairProfile();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const { probeCodex } = loadHost('src/codexCliIntegrity.ts');
  const dir = join(env.HOME, 'npm prefix');
  mkdirSync(dir);
  const old = join(env.HOME, 'codex');
  const current = join(dir, 'codex');
  env.PATH = [env.HOME, dir, '/usr/bin', '/bin'].join(':');
  env.SHELL = '/bin/sh';
  writeFileSync(old, '#!/bin/sh\necho codex-cli 0.142.3\n', { mode: 0o700 });
  writeFileSync(current, '#!/bin/sh\necho codex-cli 0.179.0\n', { mode: 0o700 });
  const probe = overrides => probeCodex(process.cwd(), process.execPath, { ...env, ...overrides });
  assert.deepEqual(await probe(), { status: 'ready', version: '0.179.0', command: [current] });
  for (const key of ['CODEX_BIN', 'CODEX_PATH', 'CODEX_CLI_PATH']) {
    assert.deepEqual(await probe({ [key]: old }), { status: 'old', version: '0.142.3', command: [old] });
  }
  const broken = '#!/bin/sh\necho private-diagnostic >&2\nexit 1\n';
  writeFileSync(old, broken);
  assert.deepEqual(await probe({ CODEX_BIN: old }), { status: 'failed', command: [old] });
  assert.equal(readFileSync(old, 'utf8'), broken);
});

test('Codex dependency status distinguishes an outdated installation from a missing CLI', async t => {
  const { root, env } = repairProfile();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const workspace = { getConfiguration: () => ({ get: () => process.execPath }) };
  const cli = join(env.HOME, 'codex');
  const { DependencyHandler } = loadHost('src/bridge/handlers/DependencyHandler.ts', { workspace }, {
    child_process: { execFile: (_, args, options, done) => {
      done(null, JSON.stringify({ command: [cli], versionLine: 'codex-cli 0.142.3' }));
    } },
  });
  const handler = new DependencyHandler({ extensionContext: { extensionPath: process.cwd() } });
  const status = await handler.codexStatus();
  assert.equal(status.status, 'installed');
  assert.equal(status.installedVersion, '0.142.3');
  assert.equal(status.meetsMinimumVersion, false);
  assert.equal(status.minimumVersion, '0.146.0');
  assert.equal(status.installPath, cli);
  assert.match(status.errorMessage, /0\.142\.3.*0\.146\.0/);
});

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
