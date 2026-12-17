import assert from 'node:assert/strict';
import { test } from 'node:test';
import { desktopOptions, checkDesktopExit } from './desktop-platform.mjs';

const hosted = { GITHUB_ACTIONS:'true', RUNNER_ENVIRONMENT:'github-hosted' };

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
