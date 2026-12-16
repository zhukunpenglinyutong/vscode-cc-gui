// Rebuild the complete previous product from Git. Neither its sources nor its
// dependencies belong in the candidate runtime or the user's working copy.
import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const task = process.argv[2];
if (!['repair', 'sessions', 'check'].includes(task)) throw new Error('Expected repair, sessions or check');
const commit = task === 'repair' ? 'c19d68abd30f4547e19bec8130aa23b8bbb8db14' : '95e2d43897b91abd94c1e73b0eb568a1e47fda48';
const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-rollback-')));
function directory(name) {
  const path = join(root, name);
  mkdirSync(path, { recursive: true });
  if (realpathSync(path) !== path) throw new Error('Untrusted path');
  return path;
}
try {
  const home = directory('home');
  const cwd = directory('source');
  const env = {
    HOME: home, USERPROFILE: home, PATH: process.env.PATH, LANG: 'en_US.UTF-8',
    CLAUDE_CONFIG_DIR: directory('home/.claude'), CODEX_HOME: directory('home/.codex'),
    TMPDIR: directory('tmp'), TMP: directory('tmp'), TEMP: directory('tmp'), npm_config_cache: directory('npm'),
    npm_config_audit: 'false', npm_config_fund: 'false',
  };
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  const tar = join(root, 'rollback.tar');
  execFileSync('git', ['archive', '--output', tar, commit], { env });
  execFileSync('tar', ['-xf', tar], { cwd, env });
  const npm = args => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, env, stdio: 'inherit' });
  for (const folder of ['.', 'webview', 'ai-bridge']) npm(['--prefix', folder, 'ci']);
  npm(['run', task === 'check' ? task : 'package:' + task]);
  if (task !== 'check') {
    const name = task === 'repair' ? 'ccgui-repair.vsix' : 'ccgui-phase-b.vsix';
    copyFileSync(join(cwd, name), name, constants.COPYFILE_EXCL);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
