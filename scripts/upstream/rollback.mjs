// Rebuild the complete previous product from Git. Neither its sources nor its
// dependencies belong in the candidate runtime or the user's working copy.
import { execFileSync } from 'node:child_process';
import { appendFileSync, constants, writeFileSync, copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const task = process.argv[2];
const repair = 'c19d68abd30f4547e19bec8130aa23b8bbb8db14';
const sessions = '95e2d43897b91abd94c1e73b0eb568a1e47fda48';
const commit = new Map([['previous','38d633772ae3ae7ceec41fb45a7aa89a065a8ed4'],
  ['repair',repair],['sessions',sessions],['check',sessions]]).get(task);
if (!commit) throw new Error('Expected previous, repair, sessions or check');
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
  if (task === 'previous') {
    // Only the README wrapper is backported. The old runtime and its lockfiles stay intact.
    appendFileSync(join(cwd,'.vscodeignore'), '\nREADME.md\nscripts/**\n');
    const script = 'scripts/package-repair.mjs';
    mkdirSync(join(cwd,'scripts'), { recursive:true });
    writeFileSync(join(cwd,script),execFileSync('git',['show',repair+':'+script],{env}),{flag:'wx'});
    execFileSync(process.execPath,[script],{cwd,env,stdio:'inherit'});
    copyFileSync(join(cwd,'ccgui-repair.vsix'),'vscode-0.2.0.vsix',constants.COPYFILE_EXCL);
  } else {
    npm(['run', task === 'check' ? task : 'package:' + task]);
  }
  if (task === 'repair' || task === 'sessions') {
    const name = task === 'repair' ? 'ccgui-repair.vsix' : 'ccgui-phase-b.vsix';
    copyFileSync(join(cwd, name), name, constants.COPYFILE_EXCL);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
