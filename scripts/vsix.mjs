import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import manifest from '../package.json' with { type: 'json' };

// Only count regular files for this exact extension version, even after older builds are moved away.
export function versionedVsix(directory) {
  const stem = `${manifest.name}-${manifest.version}`;
  let highest = 0;
  let latest;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.startsWith(stem)) continue;
    const match = /^(?:-([2-9]|[1-9]\d+))?\.vsix$/.exec(entry.name.slice(stem.length));
    if (!match) continue;
    const build = Number(match[1] ?? 1);
    if (Number.isSafeInteger(build) && build > highest) {
      highest = build;
      latest = entry.name;
    }
  }
  const next = highest ? `${stem}-${highest + 1}.vsix` : `${stem}.vsix`;
  return { latest, next };
}

const required = [
  'package.json', 'dist/extension.js', 'webview/dist/index.html',
  'webview/dist/assets/index.js', 'webview/dist/assets/style.css',
  'ai-bridge/daemon.js', 'ai-bridge/channel-manager.js', 'ai-bridge/package.json',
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
  'ai-bridge/node_modules/sql.js/package.json',
  'ai-bridge/node_modules/sql.js/dist/sql-wasm.js',
  'ai-bridge/node_modules/sql.js/dist/sql-wasm.wasm',
];

export function checkArchiveEntries(archive) {
  const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split(/\r?\n/);
  checkEntries(entries);
  return entries;
}

export function checkEntries(entries) {
  const files = new Set(entries);
  for (const file of required) {
    if (!files.has('extension/' + file)) throw new Error('Missing ' + file);
  }
  for (const file of entries) {
    if (file === 'extension.vsixmanifest' || file === '[Content_Types].xml') continue;
    const name = file.slice('extension/'.length);
    if (!file.startsWith('extension/') || file.includes('\\') || file.includes('../')
      || /(?:^|\/)(?:\.|credentials\.json$|secrets\/)|\.(?:pem|key|p12|pfx)$/i.test(name)
      || /^(?:docs\/|vscode-webview\/|AGENTS\.md|node_modules\/|src\/|webview\/(?!dist\/))/.test(name)
      || /(?:^|\/)(?:scripts|tests?|testing|fixtures|__tests__)\//.test(name)
      || /(?:\.test\.[cm]?js|\.map|\.tsx?|\.mts|\.vsix|package-lock\.json)$/.test(name)
      || (name.includes('node_modules/') && !/^ai-bridge\/node_modules\/(?:sql\.js|smol-toml|yaml)\//.test(name))) {
      throw new Error('Unexpected VSIX entry ' + file);
    }
  }
}
