// Work from committed objects only. Never apply a patch to either checkout.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const { candidate } = read('source.json');
const { raw, patched, groups, samples } = read('patches.json');
const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const dirs = Object.keys(candidate.trees);
for (const group of groups) {
  assert.ok(group.responsibility && group.tests && group.retireWhen && group.paths.length);
}
const actual = git('diff', '--name-only', '--no-renames', raw, 'HEAD', '--', ...dirs).split('\n').filter(Boolean);
const unregistered = new Set(actual);
const registered = new Set();
const issues = [];
for (const file of groups.flatMap(group => group.paths)) {
  if (registered.has(file)) issues.push('Duplicate: ' + file);
  else if (!unregistered.delete(file)) issues.push('Retired: ' + file);
  registered.add(file);
}
for (const file of unregistered) issues.push('Unregistered: ' + file);
for (const dir of dirs) {
  assert.equal(git('rev-parse', raw + ':' + dir), candidate.trees[dir]);
  const current = git('rev-parse', 'HEAD:' + dir);
  if (current !== patched[dir]) issues.push(`${dir}: ${patched[dir]} -> ${current}`);
}
if (issues.length) {
  throw new Error(['Review committed changes before updating scripts/upstream/candidate/patches.json:', ...issues].join('\n'));
}
assert.equal(git('rev-parse', 'HEAD:' + samples.path), samples.tree);
const stage = mkdtempSync(join(tmpdir(), 'ccgui-replay-'));
try {
  const archive = join(stage, 'source.tar');
  git('archive', '--output', archive, raw, ...dirs);
  execFileSync('tar', ['-xf', archive], { cwd: stage });
  const patch = execFileSync('git', ['diff', '--binary', '--no-ext-diff', '--no-textconv', raw, 'HEAD', '--', ...dirs]);
  execFileSync('git', ['apply', '--no-index', '--check', '-'], { input: patch, cwd: stage });
  execFileSync('git', ['apply', '--no-index', '-'], { input: patch, cwd: stage });
  for (const file of actual) {
    assert.equal(git('hash-object', '--no-filters', join(stage, file)), git('rev-parse', 'HEAD:' + file), file);
  }
  console.log('Verified both upstream trees, test samples and', actual.length, 'patched paths.');
} finally {
  rmSync(stage, { recursive: true, force: true });
}
