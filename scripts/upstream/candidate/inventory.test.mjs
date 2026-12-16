import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8');
const { candidate, local } = JSON.parse(read('source.json'));

test('every reviewed local difference has a decision and matches the pinned B audit', () => {
  const reports = JSON.parse(read('reports.json'));
  assert.equal(reports.length, 4);
  for (const report of reports) assert.equal(report.refs.target, candidate.sha);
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
