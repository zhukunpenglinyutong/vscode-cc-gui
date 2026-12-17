import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { desktopOptions, checkDesktopExit, installCliArgs } from './desktop-platform.mjs';

const hosted = { GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted' };

test('Windows installs through the CLI selected by the launcher across old and versioned layouts', t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'Code test ')));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  const code = join(root, 'Code.exe');
  const launcher = join(root, 'bin/code.cmd');
  mkdirSync(join(root, 'bin'));
  function cli(folder) {
    const dir = join(root, folder, 'resources/app/out');
    mkdirSync(dir, { recursive:true });
    const path = join(dir, 'cli.js');
    writeFileSync(path, 'fixture');
    return path;
  }
  const legacy = cli('');
  const active = cli('b0a88f1ae0');
  const launch = line => writeFileSync(launcher, '@echo off\r\n"%~dp0..\\Code.exe" ' + line + ' %*\r\n');
  launch('"%~dp0..\\resources\\app\\out\\cli.js" --ms-enable-electron-run-as-node');
  assert.deepEqual(installCliArgs(code, 'win32'), [legacy, '--ms-enable-electron-run-as-node']);
  launch('"%~dp0..\\b0a88f1ae0\\resources\\app\\out\\cli.js"');
  assert.deepEqual(installCliArgs(code, 'win32'), [active]);
  launch('"%~dp0..\\..\\resources\\app\\out\\cli.js"');
  assert.throws(() => installCliArgs(code, 'win32'), /Unrecognized/);
  assert.equal(readFileSync(legacy, 'utf8'), 'fixture');
  assert.equal(readFileSync(active, 'utf8'), 'fixture');
});

test('Windows reads binary VSIX entries with the system libarchive tool even without unzip', () => {
  const options = desktopOptions('win32', { ...hosted, SystemRoot:'D:\\Windows', PATH:'' });
  assert.deepEqual(options.reader, ['D:\\Windows\\System32\\tar.exe', '-xOf']);
  assert.deepEqual(options.launchArgs, []);
  assert.throws(() => desktopOptions('win32', { PATH:'untrusted' }), /SystemRoot/);
});

test('only the disposable GitHub-hosted Linux desktop needs the sandbox exception', () => {
  assert.deepEqual(desktopOptions('linux', hosted).launchArgs, ['--no-sandbox']);
  for (const env of [{}, { ...hosted, RUNNER_ENVIRONMENT:'self-hosted' }, { GITHUB_ACTIONS:'true' }]) {
    assert.deepEqual(desktopOptions('linux', env).launchArgs, []);
  }
  assert.deepEqual(desktopOptions('darwin', hosted), { reader:['unzip','-p'], launchArgs:[] });
});

test('desktop failures identify the stage and signal without exposing host output', () => {
  const child = { status:0, stdout:'private', stderr:'sensitive' };
  checkDesktopExit(child, 'launch');
  assert.throws(() => checkDesktopExit({ error:{ code:'ETIMEDOUT', message:'private' } }, 'launch'),
    { message:'VS Code launch failed with ETIMEDOUT' });
  assert.throws(() => checkDesktopExit({ ...child, status:null, signal:'SIGTRAP' }, 'launch'),
    { message:'VS Code launch failed with signal SIGTRAP' });
  assert.throws(() => checkDesktopExit({ ...child, status:1 }, 'install'),
    { message:'VS Code install failed with exit 1' });
  assert.throws(() => checkDesktopExit({ ...child, status:2, stderr:'private probe.cjs:21:4' }, 'launch'),
    { message:'VS Code launch failed with exit 2 at probe.cjs:21:4' });
});
