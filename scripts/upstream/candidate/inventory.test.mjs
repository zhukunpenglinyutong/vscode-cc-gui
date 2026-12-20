import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { changelog } from '../../../vscode-webview/extract-changelog.mjs';
import manifest from '../../../package.json' with { type: 'json' };
import lock from '../../../package-lock.json' with { type: 'json' };

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const { candidate, local } = JSON.parse(read('source.json'));

test('the extension, lockfile and displayed changelog follow the upstream release', () => {
  const parts = /^v?(\d+\.\d+)(\.\d+)?$/.exec(candidate.tag ?? candidate.version);
  if (candidate.tag === null) {
    assert.ok(Number.isSafeInteger(candidate.pullRequest) && candidate.pullRequest > 0);
    assert.match(candidate.baseRelease.sha, /^[a-f0-9]{40}$/);
    assert.ok(candidate.baseRelease.tag);
  }
  assert.ok(parts, 'Review the version mapping for a nonstandard upstream tag');
  assert.equal(manifest.version, parts[1] + (parts[2] ?? '.0'));
  assert.equal(lock.version, manifest.version);
  assert.equal(lock.packages[''].version, manifest.version);
  assert.equal(changelog[0].version, manifest.version);
  assert.ok(changelog[0].content.en && changelog[0].content.zh);
});

test('every reviewed local difference has a decision and matches the pinned B audit', () => {
  const reports = JSON.parse(read('reports.json'));
  assert.equal(reports.length, 4);
  // The original migration audit stays pinned even as the imported candidate advances.
  for (const report of reports) assert.equal(report.refs.target, '2a88d5f6e9331f6fe909f63edede17113db4cda3');
  const baseline = reports.find(r => r.refs.local === local && r.java === 350);
  const groups = JSON.parse(read('paths.json'));
  const decisions = read('README.md');
  for (const name of Object.keys(groups)) assert.ok(decisions.includes('| ' + name + ' |'), name);
  for (const dir of Object.keys(candidate.trees)) {
    for (const category of ['diverged', 'localOnly']) {
      const files = Object.values(groups).flatMap(group => group[category])
        .filter(file => file.startsWith(dir + '/')).sort();
      assert.equal(new Set(files).size, files.length);
      assert.equal(files.length, baseline.paths[dir][category]);
      assert.equal(createHash('sha256').update(JSON.stringify(files)).digest('hex'), baseline.digests[dir][category]);
    }
  }
});
