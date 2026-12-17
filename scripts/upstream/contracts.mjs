import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import reports from './candidate/reports.json' with { type: 'json' };

function rows(file, start, end, column) {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8').split(start)[1].split(end)[0];
  return text.split('\n').filter(line => line.startsWith('| ')).flatMap(line => {
    const fields = line.split('|');
    return [...fields[column].matchAll(/`([\w.-]+)`/g)].map(match => ({ group: fields[1].trim(), name: match[1] }));
  });
}

export const shared = rows('contracts.md', '## 同名消息', '## VS Code', 4);
export const local = rows('contracts.md', '## VS Code', '## 声明表外', 4);
export const upstream = rows('v0.7-events.md', '## JetBrains 独有', '## VS Code 独有', 3);

export function checkLedger(events) {
  for (const [entries, names] of [[shared, events.shared], [local, Object.keys(events.vscodeOnly)],
    [upstream, Object.keys(events.jetbrainsOnly)]]) {
    assert.deepEqual(entries.map(item => item.name).sort(), [...names].sort(), 'Review protocol inventory');
  }
}

function audit(repo, refs, expected) {
  const output = execFileSync(process.execPath, [fileURLToPath(new URL('audit.mjs', import.meta.url)),
    repo, refs.base, refs.target, refs.local], { maxBuffer: 32 * 1024 * 1024 });
  if (expected) assert.equal(createHash('sha256').update(output).digest('hex'), expected, 'Baseline drift');
  return JSON.parse(output);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const repo = process.argv[2];
  if (!repo) throw new Error('Expected JetBrains repository path');
  for (const { refs, reportSHA256 } of reports.slice(0, 2)) {
    const report = audit(repo, refs, reportSHA256);
    checkLedger(report.events);
    console.log(refs.base, report.events.introduced.length, report.events.retired.length, report.changedJava.length);
  }
  const { refs, events } = audit(repo, { ...reports[0].refs, local: 'HEAD' });
  assert.deepEqual([events.shared.length, Object.keys(events.jetbrainsOnly).length, Object.keys(events.vscodeOnly).length],
    [202,91,29], 'Review current declaration counts');
  const names = [...events.shared, ...Object.keys(events.vscodeOnly)].sort();
  const additions = ['get_sound_notification_enabled', 'get_sound_only_when_unfocused'];
  assert.deepEqual(names, [...shared, ...local, ...upstream.filter(e => events.shared.includes(e.name))]
    .map(e => e.name).concat(additions).sort(), 'Review changed VS declarations');
  console.log(refs.local, events.shared.length, Object.keys(events.jetbrainsOnly).length, Object.keys(events.vscodeOnly).length);
}
