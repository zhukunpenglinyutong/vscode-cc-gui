// Run the real bundled host module in Node tests without starting an extension host.
import { buildSync } from 'esbuild';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';

const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const modules = new Map();

export function loadHost(entry, vscode = {}, overrides = {}) {
  if (!modules.has(entry)) {
    const { outputFiles } = buildSync({
      absWorkingDir: root, entryPoints: [entry], bundle: true, write: false,
      platform: 'node', format: 'cjs', external: ['vscode'],
    });
    modules.set(entry, compileFunction(outputFiles[0].text, ['module', 'require'], { filename: entry }));
  }
  const module = { exports: {} };
  modules.get(entry)(module, id => {
    if (id === 'vscode') return vscode;
    return Object.hasOwn(overrides, id) ? overrides[id] : require(id);
  });
  return module.exports;
}
