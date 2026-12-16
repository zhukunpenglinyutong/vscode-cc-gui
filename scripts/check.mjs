// Use the same credential-free environment for local and CI verification.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-check-')));

function directory(name) {
  const target = join(root, name);
  mkdirSync(target, { recursive: true });
  if (realpathSync(target) !== target) throw new Error('Unsafe check directory');
  return target;
}

try {
  const home = directory('home');
  const temp = directory('tmp');
  const env = {
    HOME: home, USERPROFILE: home, CODEX_HOME: directory('home/.codex'),
    CLAUDE_CONFIG_DIR: directory('home/.claude'), TMPDIR: temp, TMP: temp, TEMP: temp,
    npm_config_cache: directory('npm'), npm_config_update_notifier: 'false',
  };
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'LANG', 'CI']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  for (const args of [
    ['run', 'prepare:webview'],
    ['run', 'typecheck'],
    ['run', 'test:ext'],
    ['run', 'test:bridge'],
    ['--prefix', 'webview', 'test'],
    ['run', 'test:preview-ui'],
    ['run', 'build'],
  ]) {
    const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], { env, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
