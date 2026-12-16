// Development only. Use the real loaders but resolve both providers entirely
// inside a fresh disposable HOME. No patching of the installed VSIX.
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadHost } from './load-host.mjs';
import { repairProfile } from './repair-profile.mjs';

function installPackage(dir, name, version) {
  const pkg = join(dir, 'node_modules', name);
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'package.json'), JSON.stringify({ name, version, private: true }));
  return pkg;
}

export function sessionProfile({ preview = false, legacy = false } = {}) {
  const profile = repairProfile();
  const { env } = profile;
  for (const [key, name] of Object.entries({
    DSH_HOME: '.dsh', XDG_CONFIG_HOME: '.config', KIMI_HOME: '.kimi', GROK_HOME: '.grok',
    ZCODE_HOME: '.zcode', PI_CODING_AGENT_DIR: '.pi', MINIMAX_CODE_HOME: '.minimax',
  })) {
    env[key] = join(env.HOME, name);
    mkdirSync(env[key], { recursive: true });
  }
  env.__AI_BRIDGE_ENV_PROBED = '1';
  env.TMP = env.TEMP = env.TMPDIR;
  const deps = join(env.HOME, '.codemoss/dependencies');
  const claude = installPackage(join(deps, 'claude-sdk'), '@anthropic-ai/claude-agent-sdk', preview && !legacy ? '0.3.311' : '0.3.182');
  copyFileSync(new URL('./offline-claude.mjs', import.meta.url), join(claude, 'sdk.mjs'));

  if (preview) {
    const config = join(env.HOME, '.codemoss/config.json');
    const settings = JSON.parse(readFileSync(config, 'utf8'));
    writeFileSync(config, JSON.stringify({ ...settings, aiTitleGenerationEnabled: false }));
    env.CCGUI_OFFLINE_PREVIEW = legacy ? 'legacy' : 'current';
    writeFileSync(join(claude, 'manifest.json'), JSON.stringify({ version: legacy ? '2.1.182' : '2.1.311' }));
    env.CODEX_BIN = join(env.HOME, 'codex');
    copyFileSync(new URL('./native-codex.cjs', import.meta.url), env.CODEX_BIN);
    copyFileSync(new URL('./native-catalog.cjs', import.meta.url), join(env.HOME, 'native-catalog.cjs'));
    copyFileSync(new URL('./native-history.cjs', import.meta.url), join(env.HOME, 'native-history.cjs'));
    copyFileSync(new URL('./native-modes.cjs', import.meta.url), join(env.HOME, 'native-modes.cjs'));
    copyFileSync(new URL('./native-questions.cjs', import.meta.url), join(env.HOME, 'native-questions.cjs'));
    chmodSync(env.CODEX_BIN, 0o700);
    return profile;
  }

  const dir = join(deps, 'codex-sdk');
  const sdk = installPackage(dir, '@openai/codex-sdk', '0.146.0');
  writeFileSync(join(sdk, 'index.mjs'), 'export class Codex {}');
  const cli = installPackage(dir, '@openai/codex', '0.146.0');
  mkdirSync(join(cli, 'bin'));
  copyFileSync(new URL('./offline-codex.cjs', import.meta.url), join(cli, 'bin/codex.js'));

  // The legacy SDK gate requires a platform package and a binary marker.
  // Only the synthetic Node wrapper above is executed.
  const { getCodexCliIntegrity } = loadHost('scripts/test/legacy-codex-integrity.ts');
  const { platformPackage } = getCodexCliIntegrity(dir);
  if (!platformPackage) throw new Error('The installed Codex transport does not support this platform');
  installPackage(dir, platformPackage, '0.146.0');
  const marker = getCodexCliIntegrity(dir).checkedPaths.at(-1);
  mkdirSync(dirname(marker), { recursive: true });
  writeFileSync(marker, '', { mode: 0o700 });
  return profile;
}
