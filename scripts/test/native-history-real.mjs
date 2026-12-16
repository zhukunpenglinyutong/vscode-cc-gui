// Run explicitly with the same official CLI argv and version as codex-cli-real.test.js.
// The isolated extension + daemon may read synthetic rollouts but never start a turn.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { openPage } from './runtime-c-host.mjs';
import { realCli } from './native-cli-profile.mjs';

function seed(cwd, archived, prompt) {
  const id = randomUUID();
  const timestamp = '2026-01-04T09:09:02.000Z';
  const dir = join(process.env.CODEX_HOME, archived ? 'archived_sessions' : 'sessions/2026/01/04');
  mkdirSync(dir, { recursive: true });
  const rows = [
    { timestamp, type: 'session_meta', payload: { id, timestamp, cwd, originator: 'codex_cli_rs',
      cli_version: process.env.CODEX_CLI_TEST_VERSION, source: 'cli', model_provider: 'openai' } },
    { timestamp, type: 'event_msg', payload: { type: 'user_message', message: prompt, images: [], local_images: [] } },
    { timestamp, type: 'response_item', payload: { type: 'message', role: 'user',
      content: [{ type: 'input_text', text: prompt }] } },
  ];
  const path = join(dir, 'rollout-2026-01-04T09-09-02-' + id + '.jsonl');
  const bytes = rows.map(row => JSON.stringify(row)).join('\n') + '\n';
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  return { id, path, bytes };
}

test('D6 reads real CLI live and archived threads within the isolated project', async t => {
  const { root, bridge, config, settings } = await realCli(t);
  const project = join(root, 'P');
  const live = seed(project, false, 'project live');
  const archived = seed(project, true, 'project archive');
  const sibling = seed(join(root, 'Q'), false, 'sibling private');
  const page = openPage(bridge, { provider: 'codex' });
  await page.reload();
  const last = (name = 'onCodexNativeData') => JSON.parse(page.messages.findLast(msg => msg.name === name).args[0]);
  assert.equal(await page.send('codex_native_list_threads', { requestId: 'list' }), true);
  const rows = [...last().data];
  while (last().nextCursor) {
    assert.equal(await page.send('codex_native_list_threads_page',
      { requestId: randomUUID(), cursor: last().nextCursor }), true);
    rows.push(...last().data);
  }
  assert.deepEqual(rows.map(row => [row.id, row.archived]), [[live.id, false], [archived.id, true]]);
  assert.equal(await page.send('codex_native_count_thread_messages', { requestId: 'count', threadId: live.id }), true);
  assert.equal(last().messageCount, 1);
  assert.equal(await page.send('codex_native_read_thread', { requestId: 'read', threadId: live.id }), true);
  assert.equal(last().rows[0].content, 'project live');
  assert.equal(await page.send('load_session',
    { provider: 'codex', transitionToken: 'restore', sessionId: archived.id }), true);
  assert.equal(page.binding().codexArchived, true);
  assert.match(JSON.stringify(last('updateMessages')), /project archive/);
  assert.doesNotMatch(JSON.stringify(page.messages), /sibling private/);
  assert.equal(readFileSync(config, 'utf8'), settings);
  for (const file of [live, archived, sibling]) assert.equal(readFileSync(file.path, 'utf8'), file.bytes);
});
