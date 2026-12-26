// Usage: node scripts/upstream/verify-install.mjs <Code executable> <candidate.vsix> [old.vsix repair.vsix]
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { sessionProfile } from '../test/session-profile.mjs';
import { installCliF } from '../test/cli-f.mjs';
import { checkDesktopExit, desktopOptions, installCliArgs } from './desktop-platform.mjs';
import manifest from '../../package.json' with { type: 'json' };

const { reader:[extractor, readFlag], launchArgs } = desktopOptions(process.platform, process.env);
const inputs = process.argv.slice(2).map(name => realpathSync(resolve(name)));
assert.ok([2,4].includes(inputs.length), 'Expected Code executable, candidate and optionally old + repair VSIX');
const [code, candidate, old, repair] = inputs;
const cliArgs = installCliArgs(code, process.platform);
const { root, env, history, codeArgs } = sessionProfile({ preview: true });
const cwd = join(root, 'P');
const driver = join(root, 'driver');
const result = join(root, 'result.json');
const hash = data => createHash('sha256').update(data).digest('hex');

function setup() {
  Object.assign(env, installCliF(env.HOME, cwd));
  for (const key of ['SystemRoot','WINDIR','ComSpec','PATHEXT','DISPLAY','XAUTHORITY']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  if (process.platform === 'win32') {
    env.PATH = dirname(process.execPath) + ';' + join(env.SystemRoot, 'System32');
    env.APPDATA = join(env.HOME, 'AppData/Roaming');
    env.LOCALAPPDATA = join(env.HOME, 'AppData/Local');
    for (const path of [env.APPDATA,env.LOCALAPPDATA]) mkdirSync(path, { recursive:true });
  }
  for (const path of [cwd, env.HOME, env.USERPROFILE, env.CODEX_HOME, env.CLAUDE_CONFIG_DIR,
    env.TMPDIR, codeArgs[1], codeArgs[3]]) assert.ok(realpathSync(path).startsWith(root + sep));
  mkdirSync(driver);
  writeFileSync(join(driver,'package.json'), JSON.stringify({
    name:'ccgui-test-driver', publisher:'offline', version:'1.0.0', engines:{ vscode:'^1.85.0' },
  }));
  copyFileSync(new URL('desktop-probe.cjs', import.meta.url), join(driver,'probe.cjs'));
  writeFileSync(join(cwd,'草稿 draft.md'), 'unsent draft\n');
  const files = [...history, join(cwd,'草稿 draft.md'), join(cwd,'one.js'), join(env.HOME,'.codemoss/config.json'),
    join(env.CLAUDE_CONFIG_DIR,'settings.json'), join(env.CODEX_HOME,'config.toml')];
  if (process.env.CCGUI_DESKTOP_UI === '1') {
    const skill = join(cwd, '.claude', 'skills', 'sample-skill', 'SKILL.md');
    const mcp = join(env.CLAUDE_CONFIG_DIR, '.claude.json');
    mkdirSync(dirname(skill), { recursive: true });
    writeFileSync(skill, '---\nname: sample-skill\ndescription: Offline example\n---\nSample only.\n', { flag: 'wx' });
    writeFileSync(mcp, JSON.stringify({
      mcpServers: { 'sample-server': { command: 'offline-fixture' } }, disabledMcpServers: ['sample-server'],
    }), { flag: 'wx' });
    files.push(skill, mcp);
  }
  return files.map(file => [file, hash(readFileSync(file))]);
}

function run(args, extra = {}) {
  const child = spawnSync(code, args, { cwd, env: { ...env, ...extra }, timeout: 90000, encoding:'utf8' });
  checkDesktopExit(child, extra.ELECTRON_RUN_AS_NODE ? 'install' : 'launch');
}

function install(archive) {
  const read = file => execFileSync(extractor, [readFlag,archive,'extension/' + file], { cwd, env, maxBuffer:32*1024*1024 });
  const pkg = JSON.parse(read('package.json'));
  assert.equal(pkg.name, manifest.name);
  assert.equal(pkg.publisher, manifest.publisher);
  assert.equal(pkg.version, archive === candidate ? manifest.version : '0.2.0');
  run([...cliArgs, ...codeArgs, '--install-extension', archive, '--force'],
    { ELECTRON_RUN_AS_NODE:'1' });
  const folder = realpathSync(join(root,'extensions', (pkg.publisher + '.' + pkg.name).toLowerCase() + '-' + pkg.version));
  assert.ok(folder.startsWith(join(root, 'extensions') + sep));
  for (const file of ['dist/extension.js','webview/dist/index.html','ai-bridge/daemon.js']) {
    assert.equal(hash(readFileSync(join(folder, file))), hash(read(file)), 'Installed file mismatch: ' + file);
  }
  return folder;
}

try {
  const files = setup();
  for (const archive of old ? [old,repair,candidate,repair] : [candidate]) {
    const folder = install(archive);
    rmSync(result, { force:true });
    const args = [...codeArgs, ...launchArgs, '--skip-welcome', '--skip-release-notes', '--disable-updates', '--disable-workspace-trust',
      '--disable-gpu', '--disable-telemetry', '--new-window', '--extensionDevelopmentPath=' + driver,
      '--extensionTestsPath=' + join(driver,'probe.cjs'), cwd];
    const probe = { CCGUI_EXPECTED_EXTENSION: folder, CCGUI_TEST_CANDIDATE: archive === candidate ? 'yes' : 'no' };
    if (archive === candidate && process.env.CCGUI_DESKTOP_UI === '1') {
      const { checkUi } = await import('./desktop-ui.mjs');
      await checkUi({ executablePath:code, cwd, args, env:{ ...env, ...probe, CCGUI_DESKTOP_UI:'1' } });
    } else run(args,probe);
    const evidence = JSON.parse(readFileSync(result,'utf8'));
    for (const [file, before] of files) assert.equal(hash(readFileSync(file)), before, 'Changed fixture ' + file.slice(root.length));
    console.log(JSON.stringify({ ...evidence, platform:process.platform, sha256:hash(readFileSync(archive)), unchanged:files.length }));
  }
} finally {
  rmSync(root, { recursive:true, force:true, maxRetries:4 });
}
