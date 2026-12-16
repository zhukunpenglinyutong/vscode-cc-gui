import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, appendFileSync, writeFileSync, readFileSync, symlinkSync } from 'node:fs';
import { join, sep } from 'node:path';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';
import { appendSteer, __testing as ledger } from '../ai-bridge/services/claude/steer-ledger.js';
import { rewriteSteeredQueuedCommand } from '../ai-bridge/services/claude/session-service.js';

const sessionId = 'transcript-with-steers';
const text = value => [{ type: 'text', text: value }];
const user = (uuid, content) => ({ type: 'user', uuid, message: { role: 'user', content } });
const insertion = (uuid, sourceUuid, prompt) => ({
  type: 'attachment', uuid, origin: { kind: 'peer' },
  attachment: { type: 'queued_command', commandMode: 'prompt', source_uuid: sourceUuid, prompt },
});

async function history(t) {
  const { bridge, vscode, env, root, children } = activatePreview(t, process.argv[2]);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const cwd = page.binding().cwd;
  const dir = join(env.HOME, '.codemoss', 'steer-ledger');
  const file = join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), sessionId + '.jsonl');
  for (const target of [dir, file]) assert.ok(target.startsWith(root + sep));
  mkdirSync(dir, { recursive: true });
  ledger.setBaseDir(dir);
  t.after(() => ledger.setBaseDir(null));
  const ledgerFile = ledger.ledgerPathFor(sessionId);
  const record = (steerUuid, steerId) => appendSteer(sessionId, { steerUuid, steerId, timestamp: Date.now() });
  const load = async entries => {
    const contents = entries.map((row, index) => JSON.stringify({
      sessionId, cwd, timestamp: new Date(1700000000000 + index).toISOString(), ...row,
    })).join('\n') + '\n';
    writeFileSync(file, contents);
    assert.equal(await page.send('load_session', { sessionId, provider: 'claude', transitionToken: 'open' }), true);
    await page.reload();
    assert.equal(readFileSync(file, 'utf8'), contents);
    assert.equal(children.length, 0, 'reopening history must not start or re-send anything');
    return JSON.parse(page.messages.findLast(m => m.name === 'updateMessages').args[0]);
  };
  return { load, record, ledgerFile, root };
}

test('the v0.7 ledger writer and the preview recover a folded terminal command with its original blocks', async t => {
  const { load, record, ledgerFile } = await history(t);
  appendFileSync(ledgerFile, '{"torn":\n');
  await record('inserted', 'attempt');
  const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YQ==' } };
  const command = { ...insertion('terminal', 'inserted', [image, ...text('same')]), parentUuid: 'start' };
  const expected = rewriteSteeredQueuedCommand(command, new Map([['inserted', 'attempt']]));
  const rows = await load([{ ...user('start', 'same'), parentUuid: null }, command]);
  assert.equal(rows.length, 2);
  assert.equal(rows[1].type, 'user');
  assert.equal(rows[1].raw.steered, expected.steered);
  assert.equal(rows[1].raw.steerId, expected.steerId);
  assert.equal(rows[1].raw.uuid, expected.uuid);
  assert.equal(rows[1].raw.parentUuid, expected.parentUuid);
  assert.deepEqual(rows[1].raw.message, expected.message);
  assert.equal(rows[1].timestamp, new Date(1700000000001).toISOString());
});

test('a deferred user turn is matched only by its original command UUID and never by text or origin', async t => {
  const { load, record, ledgerFile } = await history(t);
  await record('late', 'late-attempt');
  await record('current', 'current-attempt');
  appendFileSync(ledgerFile, JSON.stringify({ sessionId: 'other', steerUuid: 'foreign', steerId: 'forged' }) + '\n');
  const wrongMode = insertion('m', 'current', 'wrong mode');
  wrongMode.attachment.commandMode = 'task-notification';
  const rows = await load([
    { ...user('start', 'same'), steered: true, steerId: 'forged' },
    insertion('a', 'unknown', 'same'), insertion('b', 'foreign', 'foreign'),
    insertion('c', undefined, 'same'), wrongMode,
    { ...insertion('d', 'current', 'subagent'), isSidechain: true },
    insertion('e', 'current', 'same'), insertion('f', 'current', 'replayed copy'),
    user('late', 'same'),
  ]);
  assert.deepEqual(rows.map(row => row.content), ['same', 'same', 'same']);
  assert.equal(rows[0].raw.steerId, undefined);
  assert.equal(rows[1].raw.steerId, 'current-attempt');
  assert.equal(rows[1].raw.steered, true);
  assert.equal(rows[2].raw.steerId, 'late-attempt');
  assert.equal(rows[2].raw.steered, false);
});

test('a linked ledger cannot promote an unrelated prompt into history', async t => {
  const { ledgerFile, root, load } = await history(t);
  const outside = join(root, 'foreign-ledger.jsonl');
  writeFileSync(outside, JSON.stringify({ sessionId, steerUuid: 'foreign', steerId: 'not-ours' }));
  symlinkSync(outside, ledgerFile);
  const rows = await load([user('start', 'normal'), insertion('row', 'foreign', 'other')]);
  assert.deepEqual(rows.map(row => row.content), ['normal']);
});

test('history keeps compact summaries paired with their boundary and ignores interrupted-turn bookkeeping', async t => {
  const { load } = await history(t);
  const rows = await load([
    user('start', '/compact'), user('interrupted', '[Request interrupted by user]'),
    { type: 'system', subtype: 'compact_boundary', compact_metadata: { pre_tokens: 50, post_tokens: 7 } },
    { ...user('summary', 'compact summary'), isCompactSummary: true, isMeta: true },
  ]);
  assert.deepEqual(rows.map(row => row.type), ['user', 'system', 'user']);
  assert.deepEqual(rows[1].raw.compactMetadata, { preTokens: 50, postTokens: 7 });
  assert.equal(rows[2].raw.isCompactSummary, true);
  assert.equal(rows[2].content, 'compact summary');
});

test('dead branches, malformed attachments and conflicting ledger records cannot create insertions', async t => {
  const { load, record } = await history(t);
  await record('discarded', 'old');
  await record('used', 'active');
  await record('conflict', 'first');
  await record('conflict', 'second');
  const rows = await load([
    { ...user('root', 'root'), parentUuid: null },
    { ...insertion('obsolete', 'discarded', 'old branch'), parentUuid: 'root' },
    { ...user('formerly-visible', 'old'), parentUuid: 'obsolete' },
    { ...user('new', 'live'), parentUuid: 'root' },
    { ...insertion('malformed', 'used', [{ type: 'tool_result', content: 'invalid' }]), parentUuid: 'new' },
    { ...insertion('valid', 'used', 'current'), parentUuid: 'new' },
    { ...insertion('competing', 'conflict', 'ambiguous'), parentUuid: 'new' },
  ]);
  assert.deepEqual(rows.map(row => row.content), ['root', 'live', 'current']);
  assert.equal(rows[2].raw.steerId, 'active');
});
