import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import manifest from '../package.json' with { type: 'json' };
import { repairProfile } from './test/repair-profile.mjs';
import { checkEntries } from './vsix.mjs';

const runtime = [
  'package.json', 'dist/extension.js', 'webview/dist/index.html',
  'webview/dist/assets/index.js', 'webview/dist/assets/style.css',
  'ai-bridge/daemon.js', 'ai-bridge/package.json', 'ai-bridge/channel-manager.js',
  'ai-bridge/services/codex/codex-cli-probe.js', 'ai-bridge/services/codex/codex-cli-resolver.js',
  'ai-bridge/services/codex/codex-cli-version.js',
  'ai-bridge/services/codex/codex-appserver-service.js', 'ai-bridge/services/codex/persistent-codex-service.js',
  'runtime/cli-probe.mjs', 'ai-bridge/services/gemini/agy-binary-verifier.js',
  'ai-bridge/services/codex/codex-steer-ledger.js', 'LICENSE-kubai-icons.txt',
  'LICENSE-jetbrains.txt', 'ai-bridge/config/supplier-revision.js',
  'runtime/usage/job.mjs', 'runtime/usage/scan.mjs', 'runtime/usage/files.mjs',
  'runtime/usage/database.mjs', 'runtime/usage/cache.mjs', 'runtime/usage/native.mjs',
  'runtime/usage/parser.mjs', 'runtime/usage/prices.json', 'runtime/usage/TokenTracker-LICENSE.txt',
  'ai-bridge/node_modules/smol-toml/dist/index.js', 'ai-bridge/node_modules/smol-toml/package.json',
  'ai-bridge/node_modules/yaml/dist/index.js', 'ai-bridge/node_modules/yaml/package.json',
  'ai-bridge/node_modules/sql.js/package.json', 'ai-bridge/node_modules/sql.js/dist/sql-wasm.js',
  'ai-bridge/node_modules/sql.js/dist/sql-wasm.wasm',
].map(file => 'extension/' + file);

test('package:fast checks the file list without extracting, preserves earlier builds and rejects incomplete packages', t => {
  const { root, env } = repairProfile();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  for (const script of ['package-preview.mjs', 'inspect-vsix.mjs', 'vsix.mjs']) {
    copyFileSync(new URL(script, import.meta.url), join(root, 'scripts', script));
  }
  writeFileSync(join(root, 'package.json'), JSON.stringify(manifest));
  const readme = [
    '<picture>',
    '  <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/01-hero-en-dark.webp" />',
    '  <img src="./docs/images/illustrations/01-hero-en-light.webp" alt="CC GUI" />',
    '</picture>',
  ].join('\n');
  writeFileSync(join(root, 'README.md'), readme);
  // The stand-in archive is a list of paths. Only listing it is allowed.
  writeFileSync(join(root, 'vsce'), `#!/bin/sh
while [ "$#" -gt 0 ] && [ "$1" != "--out" ]; do
  if [ "$1" = "--readme-path" ]; then cp "$2" packaged.md; fi
  shift
done
cp entries.txt "$2"
`, { mode: 0o755 });
  writeFileSync(join(root, 'unzip'), '#!/bin/sh\n[ "$1" = "-Z1" ] && cat "$2"\n', { mode: 0o755 });
  env.PATH = root + delimiter + env.PATH;
  const run = (...args) => spawnSync('npm', ['run', 'package:fast', '--', ...args], { cwd: root, env, encoding: 'utf8' });
  const name = `${manifest.name}-${manifest.version}`;
  writeFileSync(join(root, name + '.vsix'), 'original');
  writeFileSync(join(root, 'entries.txt'), runtime.join('\n'));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const packaged = readFileSync(join(root, 'packaged.md'), 'utf8');
  assert.ok(packaged.includes(`srcset="${manifest.repository.url}/raw/HEAD/docs/images/illustrations/01-hero-en-dark.webp"`));
  assert.ok(packaged.includes('src="./docs/images/illustrations/01-hero-en-light.webp"'));
  assert.equal(readFileSync(join(root, name + '-2.vsix'), 'utf8'), runtime.join('\n'));
  assert.match(run(name + '.vsix').stderr, /Refusing to overwrite/);
  assert.equal(readFileSync(join(root, name + '.vsix'), 'utf8'), 'original');

  writeFileSync(join(root, 'entries.txt'), 'extension/package.json');
  const incomplete = run('incomplete.vsix');
  assert.notEqual(incomplete.status, 0);
  assert.match(incomplete.stderr, /Missing dist\/extension\.js/);
  assert.equal(readdirSync(root).includes('incomplete.vsix'), false);
  assert.equal(readFileSync(join(root, 'README.md'), 'utf8'), readme);
  assert.deepEqual(readdirSync(join(root, 'scripts')).filter(file => file.startsWith('vsix-')), []);
});

test('VSIX requires the complete standalone runtime', () => {
  checkEntries(runtime);
  for (const file of runtime) {
    assert.throws(() => checkEntries(runtime.filter(entry => entry !== file)), /Missing/);
  }
});

test('VSIX rejects development files and unrelated dependencies', () => {
  for (const item of ['ai-bridge/.env', 'ai-bridge/private.pem', 'ai-bridge/credentials.json',
    'docs/notes.md', 'scripts/a.js', 'AGENTS.md', '.agents/skills/ccgui-sync/SKILL.md', '.github/workflows/check.yml', 'src/a.ts',
    'ai-bridge/foo.test.mjs', 'ai-bridge/services/claude/testing/example.js', 'ai-bridge/scripts/tool.mjs',
    'webview/src/page.js', 'node_modules/a.js', 'ai-bridge/node_modules/unrelated/index.js']) {
    assert.throws(() => checkEntries([...runtime, 'extension/' + item]), /Unexpected/);
  }
});
