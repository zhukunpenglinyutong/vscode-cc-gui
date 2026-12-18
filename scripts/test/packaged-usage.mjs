import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import * as zlib from 'node:zlib';

test('packaged DSH scan uses the newest readable version and reports missing Zstd', async t => {
  const { scan } = await import(pathToFileURL(join(process.argv[2], 'runtime/usage/scan.mjs')));
  const root = mkdtempSync(join(tmpdir(), 'ccgui-usage-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dsh = join(root, 'dsh');
  const session = join(dsh, 'sessions', 'project', 'thread');
  mkdirSync(session, { recursive: true });
  const first = join(session, 'session.v1.jsonl');
  const second = join(session, 'session.v2.jsonl.zstd');
  const line = (id, inputTokens) => JSON.stringify({
    timestamp: '2026-02-02T10:10:10Z', type: 'assistant/message',
    data: { message: { id }, usage: { inputTokens, outputTokens: 5 } },
  }) + '\n';
  const original = line('old', 10);
  // zstdCompressSync(line('new', 20)) is stored here so Node 20 reads the same fixture.
  const compressed = Buffer.from('KLUv/SCMRQMAsoYVGYCpbYyohAiy/n7QETQIeuhHJOI525DGOQGAtdag03E7zPPZw1F0Qifd1hF7njfKVV7ltdW4fQ3KvCbQR5sLsz6/KNG3F/IEBR7BIwQ8fB4ZbV5T+ioFAGta4AxLqbtekx5ezgk=', 'base64');
  writeFileSync(first, original);
  writeFileSync(second, compressed);
  const updates = [];
  await scan({ dsh, cache: join(root, 'cache') }, data => updates.push(data), { source: 'DSH' });
  const last = updates.at(-1);
  const native = typeof zlib.createZstdDecompress === 'function';
  if (native) assert.equal(zlib.zstdDecompressSync(compressed).toString(), line('new', 20));
  assert.equal(last.phase, native ? 'done' : 'error');
  assert.equal(last.sources.DSH.reason, native ? undefined : 'zstd');
  assert.deepEqual(updates.flatMap(u => u.batch || []).map(row => row.slice(4, 6)), [[native ? 20 : 10, 5]]);
  assert.equal(readFileSync(first, 'utf8'), original);
  assert.deepEqual(readFileSync(second), compressed);
});
