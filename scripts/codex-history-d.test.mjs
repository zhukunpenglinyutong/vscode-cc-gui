import assert from 'node:assert/strict';
import { readFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { readNativeHistoryPage } from '../ai-bridge/services/codex/codex-native-history.js';
import { delayedReply } from './test/delayed-reply.mjs';
import { loadHost } from './test/load-host.mjs';
import { repairProfile } from './test/repair-profile.mjs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

const samples = JSON.parse(readFileSync(new URL('./test/codex-history-samples.json', import.meta.url)));
const LIST = 'codex_native_list_threads';
const NEXT = 'codex_native_list_threads_page';
const COUNT = 'codex_native_count_thread_messages';
const READ = 'codex_native_read_thread';

function fixture(t) {
  const { root } = repairProfile();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'P');
  const sibling = join(root, 'Q');
  const { CodexHistory } = loadHost('src/bridge/services/CodexHistory.ts');
  const messages = [], calls = [], responses = [], writers = new Set();
  const webview = { postMessage: value => messages.push(value) };
  const binding = { provider: 'codex', page: { view: webview }, sessionId: '', cwd, workspace: cwd };
  const remote = new CodexHistory(async (owner, method, data) => {
    calls.push({ owner, method, data });
    const value = await responses.shift();
    if (value === undefined) throw new Error('sensitive transport detail');
    return value;
  }, (_, id) => writers.has(id));
  const send = (event, payload) => {
    assert.ok(remote.supports(event));
    return remote.handle({ webview, event, content: typeof payload === 'string' ? payload : JSON.stringify(payload) }, binding);
  };
  const result = (name = 'onCodexNativeData') => JSON.parse(messages.findLast(message => message.name === name).args[0]);
  const thread = { cwd, id: 'demo', name: 'Example', path: 'private-path' };
  const read = async (items, nextCursor = null, metadata = thread) => readNativeHistoryPage(
    async method => method === 'thread/read' ? { thread: metadata }
      : { data: [{ id: 'turn', items, status: 'completed' }], nextCursor }, { threadId: metadata.id });
  return { root, cwd, sibling, calls, messages, responses, writers, binding, remote, send, result, thread, read };
}

test('D6 handoff samples match native page, scoped cursor, projection and safe failure envelopes', async t => {
  const { cwd, sibling, calls, responses, writers, send, result, thread, read } = fixture(t);
  const link = join(cwd, 'escape');
  symlinkSync(sibling, link);
  responses.push({ data: [{ ...thread, cwd: sibling }, { ...thread, cwd: link }], nextCursor: 'continue' },
    { data: [thread], nextCursor: null },
    await read([{ type: 'agentMessage', id: 'item', text: 'Reply' }], 'older'));
  assert.equal(await send(LIST, { requestId: 'first' }), true);
  assert.deepEqual(result(), { ...samples.empty, cwd });
  assert.equal(await send(NEXT, { requestId: 'forged', cursor: 'invalid' }), false);
  assert.equal(await send(NEXT, { requestId: 'page2', cursor: 'continue' }), true);
  assert.equal(calls[1].data.params.cursor, 'continue');
  assert.equal(result().data[0].path, undefined);
  assert.equal(await send(READ, { requestId: 'read', threadId: 'demo' }), true);
  assert.deepEqual(result(), { ...samples.page, cwd });
  assert.equal(await send(READ, { requestId: 'missing', threadId: 'elsewhere' }), false);
  assert.deepEqual(result(), { ...samples.missing, cwd });
  assert.equal(calls.length, 3);
  writers.add('demo');
  assert.equal(await send(READ, { requestId: 'busy', threadId: 'demo' }), false);
  assert.deepEqual(result(), { ...samples.busy, cwd });
});

test('list revisions own counts, failed pages can retry and old pages cannot authorize reads', async t => {
  const { responses, remote, calls, binding, send, result, thread, messages } = fixture(t);
  const delayed = delayedReply();
  responses.push(delayed.promise, { data: [thread], nextCursor: 'page2' },
    { data: [], nextCursor: 'page2' }, { data: [{ ...thread, id: 'new' }], nextCursor: null },
    { threadId: 'demo', messageCount: 0 }, { threadId: 'other', messageCount: 0 });
  const stale = send(LIST, { requestId: 'old' });
  await send(LIST, { requestId: 'fresh' });
  delayed.resolve({ data: [{ ...thread, id: 'stale' }], nextCursor: null });
  assert.equal(await stale, false);
  assert.equal(messages.length, 1);
  assert.equal(await remote.read(binding, 'stale'), undefined);
  assert.equal(await send(NEXT, { requestId: 'bad', cursor: 'page2' }), false);
  assert.equal(await send(NEXT, { requestId: 'retry', cursor: 'page2' }), true);
  assert.equal(await send(COUNT, { requestId: 'count', threadId: 'demo', params: { path: 'spoofed' } }), true);
  assert.equal(result().messageCount, 0);
  assert.equal(calls.at(-1).data.params.path, 'private-path');
  assert.equal(await send(COUNT, { requestId: 'wrong', threadId: 'demo' }), false);
  assert.equal(result().messageCount, undefined);
  assert.equal(await send(COUNT, { requestId: 'alien', threadId: 'stale' }), false);
  assert.equal(await send(LIST, '{'), false);
  assert.equal(calls.length, 6);
});

test('native restore validates every page before switching and records historical commands only for display', async t => {
  const { responses, calls, binding, remote, thread, read, sibling } = fixture(t);
  binding.sessionId = thread.id;
  const command = { type: 'commandExecution', id: 'cmd', status: 'completed', command: 'echo replay-only' };
  const first = await read([command], 'earlier');
  const earlier = await read([{ id: 'p', type: 'userMessage', content: [
    { type: 'text', text: '<environment_context>hidden</environment_context>Question' },
  ] }, command]);
  responses.push(first, earlier);
  const valid = await remote.read(binding, thread.id);
  assert.equal(valid.rows[0].content, 'Question');
  assert.doesNotMatch(JSON.stringify(valid), /hidden/);
  assert.equal(valid.rows.filter(row => row.raw.codexItemId === 'cmd').length, 1);
  assert.match(JSON.stringify(valid), /replay-only/);
  assert.deepEqual(calls.map(call => call.method), ['codex.readHistoryPage', 'codex.readHistoryPage']);
  responses.push(first, { ...earlier, thread: { ...thread, cwd: sibling } });
  await assert.rejects(remote.read(binding, thread.id));
  responses.push(first, first);
  assert.equal(await remote.read(binding, thread.id), undefined);
  responses.push({ ...first, thread: { ...thread, id: 'other' } });
  await assert.rejects(remote.read(binding, thread.id));
  responses.push({ ...first, cursor: null });
  await assert.rejects(remote.read(binding, thread.id));
  assert.equal(binding.sessionId, thread.id);
});

test('archives stay read-only, file receipts reject mismatched rows and the session identity is authoritative', async t => {
  const { responses, calls, binding, remote, thread, read, send, result } = fixture(t);
  responses.push({ data: [], nextCursor: null }, { data: [thread] }, await read([]));
  assert.equal(await send(LIST, { requestId: 'first' }), true);
  assert.equal(await send(NEXT, { requestId: 'archive', cursor: result().nextCursor }), true);
  assert.equal(calls[1].data.params.archived, true);
  assert.equal(calls[1].data.params.cursor, null);
  assert.equal(result().data[0].archived, true);
  assert.equal((await remote.read(binding, 'demo')).archived, true);
  const payload = { requestId: 'files', threadId: 'demo', params: { fileChangesOnly: true, includeTurns: true } };
  assert.equal(await send(READ, payload), false);
  binding.sessionId = 'demo';
  responses.push({ thread, fileChangeMessages: [{ codexThreadId: 'foreign', message: { content: [] } }] },
    { thread, fileChangeMessages: [] });
  assert.equal(await send(READ, payload), false);
  assert.equal(result().fileChangeMessages, undefined);
  assert.equal(await send(READ, payload), true);
  assert.deepEqual(calls.at(-1).data, { threadId: 'demo', params: { fileChangesOnly: true } });
  assert.deepEqual(result().fileChangeMessages, []);
});

test('subagent batches omit unreadable children and reject foreign roots without returning paths or error details', async t => {
  const { binding, sibling, calls, responses, send, result, messages, thread } = fixture(t);
  binding.sessionId = 'demo';
  const agents = [{ toolUseId: 'a', agentId: 'child', nativeTaskId: 'task' }, { toolUseId: 'b', agentId: 'outside' }];
  const payload = { provider: 'codex', sessionId: 'demo', requestId: 'demo:1', agents };
  const child = { ...thread, id: 'child', parentThreadId: 'demo' };
  responses.push({ thread: child }, { thread: { ...child, id: 'outside', cwd: sibling } },
    { success: true, agentId: 'child', parentThreadId: 'demo', completed: false, status: 'running' });
  assert.equal(await send('load_subagent_statuses', payload), false);
  const outcome = result('onSubagentStatusesLoaded');
  assert.equal(outcome.code, 'read_failed');
  assert.equal(outcome.requestId, 'demo:1');
  assert.equal(outcome.statuses.length, 1);
  assert.equal(outcome.statuses[0].nativeTaskId, 'task');
  assert.equal(await send('load_subagent_session', { ...payload, ...agents[0], sessionId: 'other' }), false);
  assert.equal(calls.length, 3);
  assert.equal(await send('load_subagent_session', { ...payload, ...agents[0] }), false);
  assert.equal(result('onSubagentHistoryLoaded').messages, undefined);
  assert.doesNotMatch(JSON.stringify(messages), /sensitive|private-path/);
});

async function openCodex(bridge) {
  const page = openPage(bridge);
  await page.reload();
  assert.equal(await page.send('create_new_session', { provider: 'codex', transitionToken: 'choose' }), true);
  const last = (name = 'onCodexNativeData') => JSON.parse(page.messages.findLast(m => m.name === name).args[0]);
  const load = (sessionId, transitionToken) => page.send('load_session', { sessionId, transitionToken, provider: 'codex' });
  return { ...page, last, load };
}

test('preview history routes through the daemon, native pages, scoped counts, read-only archives and verified subagents', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = await openCodex(bridge);
  assert.equal(await page.send(LIST, { requestId: 'first' }), true);
  assert.equal(page.last().data[0].id, 'codex-demo');
  const cursor = page.last().nextCursor;
  assert.ok(cursor);
  assert.equal(await page.send(NEXT, { cursor, requestId: 'archives' }), true);
  const [archive] = page.last().data;
  assert.equal(archive.archived, true);
  assert.doesNotMatch(JSON.stringify(page.messages), /Codex Q private/);
  const threadId = 'codex-demo';
  assert.equal(await page.send(COUNT, { threadId, requestId: 'count' }), true);
  assert.equal(page.last().messageCount, 6);
  assert.equal(await page.load(archive.id, 'open-archive'), true);
  assert.match(JSON.stringify(page.last('updateMessages')), /Archived read-only result/);
  const original = page.binding();
  assert.equal(original.codexArchived, true);
  assert.equal(await page.send('send_message', { text: 'change' }), false);
  assert.equal(page.messages.findLast(m => m.type === 'bridge_result').code, 'codex_archived');
  assert.equal(await page.send('codex_preconnect'), false);
  assert.equal(await page.load('other', 'foreign'), false);
  assert.equal(page.binding(), original);
  assert.equal(await page.send('deep_search_history', 'codex'), true);
  assert.equal(JSON.parse(page.messages.findLast(m => m.type === 'history_data').content).sessions.length, 2);
  assert.equal(await page.load(threadId, 'open-live'), true);
  assert.match(JSON.stringify(page.last('updateMessages')), /replay-only/);
  assert.equal(page.active().length, 0);
  assert.equal(await page.send(READ, { threadId, requestId: 'ledger', params: { fileChangesOnly: true } }), true);
  assert.deepEqual(page.last().fileChangeMessages, []);
  const own = { sessionId: threadId, provider: 'codex' };
  const agent = { toolUseId: 'spawn', agentId: 'codex-child' };
  assert.equal(await page.send('load_subagent_statuses', { ...own, agents: [agent], requestId: 'status:1' }), true);
  assert.equal(page.last('onSubagentStatusesLoaded').statuses[0].completed, true);
  assert.equal(await page.send('load_subagent_session', { ...own, ...agent }), true);
  assert.match(JSON.stringify(page.last('onSubagentHistoryLoaded')), /Offline child complete/);
  assert.equal(await page.send('load_subagent_session', { ...own, ...agent, agentId: archive.id }), false);
  assert.equal(page.last('onSubagentHistoryLoaded').messages, undefined);
});

test('a second preview page can inspect an occupied native thread without claiming it, then resume after release', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await openCodex(bridge);
  const q = await openCodex(bridge);
  assert.equal(await p.send('send_message', { text: 'keep this prompt' }), true);
  await waitFor('first persisted turn', () => !p.active().length);
  const threadId = p.binding().sessionId;
  assert.equal(await q.send(LIST, { requestId: 'q' }), true);
  assert.equal(q.last().data.find(row => row.id === threadId)?.ownedElsewhere, true);
  assert.equal(await q.load(threadId, 'read-owned'), true);
  assert.match(JSON.stringify(q.last('updateMessages')), /keep this prompt/);
  assert.equal(await q.send('send_message', { text: 'blocked' }), false);
  assert.equal(q.messages.findLast(m => m.type === 'bridge_result').code, 'codex_other_writer');
  assert.equal(await p.send('codex_release_thread'), true);
  assert.equal(await q.send('send_message', { text: 'resume' }), true);
  await waitFor('resumed native thread', () => !q.active().length);
  assert.equal(q.binding().sessionId, threadId);
  assert.equal(await q.send('create_new_session', { provider: 'codex', transitionToken: 'clear' }), true);
  assert.equal(await q.send('load_history_data', 'codex'), true);
  assert.equal(await q.load(threadId, 'reopen'), true);
  const data = JSON.stringify(q.last('updateMessages'));
  assert.match(data, /keep this prompt/);
  assert.match(data, /resume/);
  assert.doesNotMatch(data, /blocked/);
});

test('reload, cancellation and mismatched providers cannot resurrect stale projections', async t => {
  const { cwd, calls, responses, read, remote, binding, send, messages, thread } = fixture(t);
  assert.equal(await send(LIST, { provider: 'claude', requestId: 'foreign' }), false);
  assert.equal(calls.length, 0);
  responses.push({ data: [thread] });
  assert.equal(await send(LIST, { requestId: 'matching' }), true);
  const count = delayedReply();
  responses.push(count.promise);
  const pending = send(COUNT, { threadId: thread.id, requestId: 'stale-count' });
  const before = messages.length;
  binding.page.view = { postMessage: value => messages.push(value) };
  count.resolve({ threadId: thread.id, messageCount: 2 });
  assert.equal(await pending, false);
  assert.equal(messages.length, before);
  const cancel = new AbortController();
  const delayed = delayedReply();
  responses.push(delayed.promise);
  const load = remote.read(binding, thread.id, cancel.signal);
  cancel.abort();
  delayed.resolve(await read([], 'continuation'));
  assert.equal(await load, undefined);
  assert.equal(calls.length, 3);
  const projected = await read([{ id: 'item', type: 'agentMessage', text: 'safe' }]);
  projected.messages[0].raw.unexpectedPath = cwd + '/hidden';
  responses.push(projected);
  assert.doesNotMatch(JSON.stringify(await remote.read(binding, thread.id)), /hidden/);
});

test('native file ledger only returns typed projected receipts for the open thread', async t => {
  const { send, result, read, responses, binding, thread } = fixture(t);
  binding.sessionId = thread.id;
  const projected = await read([{ type: 'fileChange', id: 'p', status: 'completed', changes: [] }]);
  const raw = projected.messages[0].raw;
  const request = { requestId: 'receipt', threadId: thread.id, params: { fileChangesOnly: true } };
  responses.push({ thread, fileChangeMessages: [{ ...raw, message: { content: [{ type: 'text', text: 'unexpected' }] } }] },
    { thread, fileChangeMessages: [raw] });
  assert.equal(await send(READ, request), false);
  assert.equal(await send(READ, request), true);
  assert.equal(result().fileChangeMessages[0].codexItemId, 'p');
});
