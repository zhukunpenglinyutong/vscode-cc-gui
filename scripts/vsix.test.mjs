import assert from 'node:assert/strict';
import test from 'node:test';
import { checkEntries } from './vsix.mjs';

const runtime = [
  'package.json', 'dist/extension.js', 'webview/dist/index.html',
  'webview/dist/assets/index.js', 'webview/dist/assets/style.css',
  'ai-bridge/daemon.js', 'ai-bridge/package.json', 'ai-bridge/channel-manager.js',
  'ai-bridge/services/codex/codex-cli-probe.js', 'ai-bridge/services/codex/codex-cli-resolver.js',
  'ai-bridge/services/codex/codex-appserver-service.js', 'ai-bridge/services/codex/persistent-codex-service.js',
  'runtime/cli-probe.mjs', 'ai-bridge/services/gemini/agy-binary-verifier.js',
  'LICENSE-jetbrains.txt', 'ai-bridge/config/supplier-revision.js',
  'runtime/usage/job.mjs', 'runtime/usage/scan.mjs', 'runtime/usage/files.mjs',
  'runtime/usage/database.mjs', 'runtime/usage/cache.mjs', 'runtime/usage/native.mjs',
  'runtime/usage/parser.mjs', 'runtime/usage/prices.json', 'runtime/usage/TokenTracker-LICENSE.txt',
  'ai-bridge/node_modules/smol-toml/dist/index.js', 'ai-bridge/node_modules/smol-toml/package.json',
  'ai-bridge/node_modules/yaml/dist/index.js', 'ai-bridge/node_modules/yaml/package.json',
  'ai-bridge/node_modules/sql.js/package.json', 'ai-bridge/node_modules/sql.js/dist/sql-wasm.js',
  'ai-bridge/node_modules/sql.js/dist/sql-wasm.wasm',
].map(file => 'extension/' + file);

test('VSIX requires the complete standalone runtime', () => {
  checkEntries(runtime);
  for (const file of runtime) {
    assert.throws(() => checkEntries(runtime.filter(entry => entry !== file)), /Missing/);
  }
});

test('VSIX rejects development files and unrelated dependencies', () => {
  for (const item of ['ai-bridge/.env', 'ai-bridge/private.pem', 'ai-bridge/credentials.json',
    'docs/notes.md', 'scripts/a.js', 'AGENTS.md', '.github/workflows/check.yml', 'src/a.ts',
    'ai-bridge/foo.test.mjs', 'ai-bridge/services/claude/testing/example.js', 'ai-bridge/scripts/tool.mjs',
    'webview/src/page.js', 'node_modules/a.js', 'ai-bridge/node_modules/unrelated/index.js']) {
    assert.throws(() => checkEntries([...runtime, 'extension/' + item]), /Unexpected/);
  }
});
