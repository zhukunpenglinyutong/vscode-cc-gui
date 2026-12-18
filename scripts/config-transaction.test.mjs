import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHost } from './test/load-host.mjs';

for (const external of [false, true]) {
  test('activation verification failure respects replacement ownership (external=' + external + ')', t => {
    const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'provider-recovery-')));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const route = join(root, 'config.toml');
    const activation = join(root, 'config.json');
    fs.writeFileSync(route, 'model = "old"');
    fs.writeFileSync(activation, '{"current":"old"}');
    let failNextRead = false;
    let replacements = 0;
    const { commitConfig, readSnapshot } = loadHost('src/bridge/services/configTransaction.ts', {}, {
      fs: {
        ...fs,
        renameSync(from, to) {
          fs.renameSync(from, to);
          if (to === activation && ++replacements === 1) {
            if (external) {
              // Another writer may even have saved the very same bytes.
              fs.copyFileSync(to, join(root, 'other'));
              fs.renameSync(join(root, 'other'), to);
            }
            failNextRead = true;
          }
        },
        readFileSync(file, ...args) {
          if (file === activation && failNextRead) {
            failNextRead = false;
            throw new Error('temporary read failure');
          }
          return fs.readFileSync(file, ...args);
        },
      },
    });
    assert.throws(() => commitConfig([
      { before: readSnapshot(route), content: 'model = "new"' },
      { before: readSnapshot(activation), content: '{"current":"new"}' },
    ]), /conflict|cannot read/i);
    assert.equal(fs.readFileSync(activation, 'utf8'), external ? '{"current":"new"}' : '{"current":"old"}');
    assert.equal(fs.readFileSync(route, 'utf8'), 'model = "old"');
    assert.equal(replacements, external ? 1 : 2);
    assert.deepEqual(fs.readdirSync(root).sort(), ['config.json', 'config.toml']);
  });
}
