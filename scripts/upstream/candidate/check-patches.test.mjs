import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

test('patch review reports path and tree drift together without updating the manifest', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'ccgui-patches-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const write = (name, content) => writeFileSync(join(cwd, name), content);
  const commit = () => {
    git('add', 'webview', 'samples');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture');
  };
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  mkdirSync(join(cwd, 'webview'));
  write('samples', 'unchanged\n');
  write('webview/queue.ts', 'original\n');
  commit();
  const raw = git('rev-parse', 'HEAD');
  const trees = { webview: git('rev-parse', 'HEAD:webview') };
  const samples = { path: 'samples', tree: git('rev-parse', 'HEAD:samples') };
  write('webview/queue.ts', 'updated\n');
  write('webview/queue.test.ts', 'regression\n');
  commit();
  const current = git('rev-parse', 'HEAD:webview');
  copyFileSync(new URL('check-patches.mjs', import.meta.url), join(cwd, 'check-patches.mjs'));
  write('source.json', JSON.stringify({ candidate: { trees } }));
  function check(paths, webview) {
    const groups = [{ paths, responsibility: 'queue', tests: 'restore', retireWhen: 'upstream supports restore' }];
    const manifest = JSON.stringify({ raw, samples, groups, patched: { webview } });
    write('patches.json', manifest);
    const result = spawnSync(process.execPath, ['check-patches.mjs'], { cwd, encoding: 'utf8' });
    assert.equal(readFileSync(join(cwd, 'patches.json'), 'utf8'), manifest);
    return result;
  }
  const drift = check(['webview/queue.ts', 'webview/retired.ts'], trees.webview);
  assert.equal(drift.status, 1);
  assert.match(drift.stderr, /Unregistered: webview\/queue\.test\.ts/);
  assert.match(drift.stderr, /Retired: webview\/retired\.ts/);
  assert.ok(drift.stderr.includes(`webview: ${trees.webview} -> ${current}`));
  const paths = ['webview/queue.ts', 'webview/queue.test.ts'];
  assert.equal(check(paths, trees.webview).status, 1);
  assert.equal(check([...paths, paths[0]], current).status, 1);
  const reviewed = check(paths, current);
  assert.equal(reviewed.status, 0, reviewed.stderr);
});
