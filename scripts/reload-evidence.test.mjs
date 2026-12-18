import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadHost } from './test/load-host.mjs';
import { mockVscode } from './test/bridge-fixture.mjs';

function harness(t) {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-evidence-')));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const state = new Map();
  const globalState = {
    get: (key, fallback) => state.get(key) ?? fallback,
    update: async (key, value) => state.set(key, value),
  };
  const { BridgeServer } = loadHost('src/bridge.ts', mockVscode(cwd));
  // No daemon or other extension files exist under this synthetic extension path.
  const bridge = new BridgeServer({ extensionPath: cwd, globalState, subscriptions: [] });
  t.after(() => bridge.dispose());
  const messages = [];
  const raw = { postMessage: message => messages.push(message) };
  bridge.registerWebview(raw);
  const sessions = bridge._sessions;
  const binding = sessions.replace(sessions.get(raw), 'codex', { sessionId: 'same' });
  const open = epoch => {
    sessions.open(binding, epoch);
    binding.page.decode({ type: 'bridge', payload: 'frontend_ready', epoch });
    return binding.page.view;
  };
  const file = { filePath: join(cwd, 'file.txt'), status: 'M',
    operations: [{ toolUseId: 'edit', oldString: 'before', newString: 'after' }] };
  const scope = { requestId: 'r', provider: 'codex', sessionId: 'same' };
  const service = bridge._fileUndo;
  const edit = (view, resultPage = () => view) => {
    writeFileSync(file.filePath, 'user before');
    service.observe({ ...scope, webview: view }, { type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'edit', name: 'Edit', input: { file_path: file.filePath, edits: file.operations } },
    ] } });
    writeFileSync(file.filePath, 'user after');
    service.observe({ ...scope, webview: resultPage() }, { type: 'user', message: { content: [
      { type: 'tool_result', tool_use_id: 'edit' },
    ] } });
  };
  const read = () => readFileSync(file.filePath, 'utf8');
  const undo = webview => service.undo({ ...scope, webview }, file);
  const rename = webview => bridge._historyService.updateHistoryTitle(
    JSON.stringify({ sessionId: 'same', provider: 'codex', title: 'manual' }), webview);
  return { bridge, sessions, binding, raw, state, messages, open, edit, read, undo, rename };
}

test('verified edits survive two page reloads, including one between tool use and result', async t => {
  const { open, edit, read, undo } = harness(t);
  edit(open(1), () => open(2));
  const current = open(3);
  assert.equal((await undo(current)).success, true);
  assert.equal(read(), 'user before');
  assert.equal((await undo(current)).success, false);
});

test('chat title evidence survives reload but expired pages cannot persist titles or receive replies', async t => {
  const { bridge, open, rename, state, messages } = harness(t);
  const old = open(1);
  bridge._historyService.recordSessionId('same', old, 'codex');
  const current = open(2);
  messages.length = 0;
  assert.equal(await rename(old), undefined);
  assert.equal(state.size, 0);
  assert.equal(messages.length, 0);
  assert.equal((await rename(current))?.title, 'manual');
  assert.equal(state.size, 1);
  assert.equal(messages.at(-1).epoch, 2);
});

test('session replacement and disposal invalidate receipts even for identical absolute paths and IDs', async t => {
  const { sessions, binding, raw, open, edit, undo, read, rename, bridge, state } = harness(t);
  const original = open(1);
  edit(original);
  bridge._historyService.recordSessionId('same', original, 'codex');
  const next = sessions.replace(binding, 'codex', { sessionId: 'same' });
  for (const candidate of [next.page.view, original]) {
    assert.equal((await undo(candidate)).status, 'conflict');
    assert.equal(await rename(candidate), undefined);
  }
  edit(next.page.view);
  const detached = next.page.view;
  sessions.close(raw);
  assert.equal((await undo(detached)).status, 'conflict');
  assert.equal(read(), 'user after');
  assert.equal(state.size, 0);
});

test('an absolute-path undo cannot complete after the originating page loses ownership', async t => {
  const { open, edit, undo, read } = harness(t);
  const old = open(1);
  edit(old);
  const pending = undo(old);
  const current = open(2);
  assert.equal((await pending).status, 'conflict');
  assert.equal(read(), 'user after');
  assert.equal((await undo(current)).success, true);
});
