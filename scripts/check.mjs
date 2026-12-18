// Use the same credential-free environment for local and CI verification.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const launchers = process.argv[2] === '--launchers';
const bridgeOnly = launchers || process.argv[2] === '--bridge';
// The Gemini fixture tests a non-temporary HOME distinct from its temporary
// workspace. Create a private, short-lived directory even in an archived checkout.
function bridgeHome() {
  const base = process.platform === 'darwin' ? '/Users/Shared'
    : process.platform === 'linux' && /^\/(var\/)?tmp(\/|$)/.test(process.cwd()) ? '/dev/shm' : process.cwd();
  return realpathSync(mkdtempSync(join(base, '.ccgui-test-home-')));
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-check-')));

function directory(name) {
  const target = join(root, name);
  mkdirSync(target, { recursive: true });
  if (realpathSync(target) !== target) throw new Error('Unsafe check directory');
  return target;
}

let isolated;
try {
  const home = bridgeOnly ? (isolated = bridgeHome()) : directory('home');
  const temp = directory('tmp');
  const env = {
    HOME: home, USERPROFILE: home, CODEX_HOME: directory('home/.codex'),
    CLAUDE_CONFIG_DIR: directory('home/.claude'), TMPDIR: temp, TMP: temp, TEMP: temp,
    npm_config_cache: directory('npm'), npm_config_update_notifier: 'false',
  };
  for (const key of ['PATH', 'SystemRoot', 'ComSpec', 'PATHEXT', 'LANG', 'CI']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (bridgeOnly) {
    // The upstream suites replace HOME per file. A parent override would
    // override those fixtures, even when the parent is already isolated.
    delete env.CLAUDE_CONFIG_DIR;
    delete env.CODEX_HOME;
    for (const key of ['CLAUDE_COMMAND_TEST_SDK_PATH', 'CLAUDE_IMAGE_TEST_SDK_PATH']) {
      if (process.env[key]) env[key] = realpathSync(process.env[key]);
    }
    const suites = launchers ? [
      'scripts/codex-windows-probe.test.mjs',
      'ai-bridge/utils/cli-path.test.js', 'ai-bridge/utils/claude-cli-path.test.js',
      'ai-bridge/services/commit-message.test.js', 'ai-bridge/services/codex/codex-cli-resolver.test.js',
      'ai-bridge/services/claude/mcp-status/process-launcher.test.js',
      'ai-bridge/services/claude/message-rewind.options.test.mjs',
    ] : ['ai-bridge/**/*.test.js', 'ai-bridge/**/*.test.mjs'];
    const child = spawnSync(process.execPath, ['--experimental-sqlite', '--test', ...suites], { env, stdio: 'inherit' });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } else for (const args of [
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
  if (isolated) rmSync(isolated, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
}
