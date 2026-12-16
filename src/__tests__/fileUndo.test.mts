import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test, type TestContext } from 'node:test';
import { loadHost } from '../../scripts/test/load-host.mjs';
import { bridgeFixture } from '../../scripts/test/bridge-fixture.mjs';

function harness(t: TestContext, remoteName?: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ccgui-undo-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'P');
  const outside = path.join(root, 'Q');
  for (const dir of [project, outside]) fs.mkdirSync(dir);
  const file = (name: string, content: string | Buffer) => {
    const p = path.join(project, name);
    fs.writeFileSync(p, content);
    return p;
  };
  const docs: object[] = [];
  const deletions: boolean[] = [];
  const commands: string[] = [];
  const vscode = {
    env: { remoteName },
    Uri: { file: (fsPath: string) => ({ fsPath, scheme: 'file' }) },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: project, scheme: 'file' } }],
      textDocuments: docs,
      fs: {
        readFile: ({ fsPath }) => fs.promises.readFile(fsPath),
        writeFile: ({ fsPath }, data) => fs.promises.writeFile(fsPath, data),
        delete: async (_uri, options) => {
          deletions.push(options.useTrash);
          throw new Error('No trash');
        },
      },
    },
    commands: { executeCommand: async (command: string) => commands.push(command) },
  };
  const { UndoFileHandler } = loadHost('src/bridge/handlers/UndoFileHandler.ts', vscode);
  const { FileHandler } = loadHost('src/bridge/handlers/FileHandler.ts', vscode);
  const { FileUndoService } = loadHost('src/bridge/services/FileUndoService.ts', vscode);
  const replies: unknown[] = [];
  const webview = { postMessage: ({ content }) => replies.push(JSON.parse(content)) };
  const service = new FileUndoService(() => project);
  const handler = new UndoFileHandler(service);
  const scope = { provider: 'claude', sessionId: 'session', requestId: 'request' };
  const undo = async (payload, extra = {}, target = webview) => {
    const event = payload.files ? 'undo_all_file_changes' : 'undo_file_changes';
    await handler.handle({ event, content: JSON.stringify({ ...scope, ...payload, ...extra }), webview: target });
    return replies.pop();
  };
  const refresh = (filePath: string) => new FileHandler({}).handle({
    event: 'refresh_file', content: JSON.stringify({ filePath }), webview,
  });
  function record(change, metadata = undefined, error = false, apply = () => {}) {
    const { filePath, operations, status } = change;
    const [first] = operations;
    const input = status === 'A' ? { content: first.newString } : { edits: operations };
    const call = { type: 'tool_use', id: first.toolUseId, name: status === 'A' ? 'Write' : 'Edit',
      input: { file_path: filePath, ...input } };
    const result = { type: 'tool_result', tool_use_id: first.toolUseId, is_error: error };
    const source = { ...scope, webview };
    service.observe(source, { type: 'assistant', message: { content: [call] } });
    apply();
    service.observe(source, { type: 'user', message: { content: [result] }, tool_use_result: metadata });
    return change;
  }
  function applyEdit(change, after = 'after') {
    return record(change, undefined, false, () => fs.writeFileSync(change.filePath, after));
  }
  return { project, outside, file, undo, refresh, docs, commands, deletions, record, applyEdit, webview, service };
}

function edit(filePath: string, oldString = 'before', newString = 'after') {
  return { filePath, status: 'M', operations: [{ oldString, newString, toolUseId: 'tool' }] };
}

test('undo does not guess which repeated fragment or partially matching operation to reverse', async t => {
  const { file, undo, applyEdit } = harness(t);
  const f = file('repeat', 'before after');
  assert.match((await undo(applyEdit(edit(f), 'after after'))).error, /multiple/);
  assert.equal(fs.readFileSync(f, 'utf8'), 'after after');
});

test('a frontend A flag alone must never authorize deletion', async t => {
  const { file, undo, deletions } = harness(t);
  await undo({ filePath: file('created', 'user edit'), status: 'A' });
  assert.deepEqual(deletions, []);
});

test('workspace symlink escape is read-only', async t => {
  const { file, undo, project, outside } = harness(t);
  const actual = file('../Q/file', 'after');
  fs.symlinkSync(outside, path.join(project, 'linked'), 'junction');
  assert.equal((await undo(edit('linked/file'))).success, false);
  assert.equal(fs.readFileSync(actual, 'utf8'), 'after');
});

test('refresh never reverts unsaved edits', async t => {
  const { docs, file, commands, refresh } = harness(t);
  const f = file('dirty', 'after');
  docs.push({ uri: { fsPath: f, scheme: 'file' }, isDirty: true, version: 1 });
  await refresh(f);
  assert.deepEqual(commands, []);
  assert.equal(fs.readFileSync(f, 'utf8'), 'after');
});

test('only verified operations can be reversed, from last to first, preserving user changes and BOM', async t => {
  const { file, undo, applyEdit } = harness(t);
  const f = file('edited', '\uFEFFuser edit\r\nbefore\r\nend\r\n');
  const change = edit(f, 'before\nend', 'intermediate\nend');
  change.operations.push({ oldString: 'intermediate', newString: 'after', toolUseId: 'tool' });
  applyEdit(change, '\uFEFFuser edit\r\nafter\r\nend\r\n');
  for (const scope of [{ sessionId: 'other' }, { provider: 'codex' }]) {
    assert.equal((await undo(change, scope)).success, false);
  }
  assert.equal((await undo(edit(f, 'forged'))).success, false);
  assert.equal((await undo(change)).success, true);
  assert.equal(fs.readFileSync(f, 'utf8'), '\uFEFFuser edit\r\nbefore\r\nend\r\n');
  assert.equal((await undo(change)).success, false);
});

test('rejects partial, stats-only, missing originals, overlaps and changed files without HEAD fallback', async t => {
  const { file, undo, applyEdit } = harness(t);
  for (const [i, operations] of [
    [edit('', 'before', 'missing'), edit('')],
    [edit('', '', 'after')], [edit('', ' ', 'after')], [edit('', 'old', ' ')],
    [edit('', 'old', 'aa')],
  ].entries()) {
    const f = file('item' + i, 'before aaa');
    const change = { ...edit(f), operations: operations.flatMap(o => o.operations) };
    const result = await undo(applyEdit(change, 'after aaa'));
    assert.equal(result.status, 'conflict');
    assert.equal(fs.readFileSync(f, 'utf8'), 'after aaa');
  }
  const f = file('changed', 'before');
  applyEdit(edit(f));
  fs.writeFileSync(f, 'after user');
  assert.equal((await undo(edit(f))).status, 'conflict');
  assert.equal(fs.readFileSync(f, 'utf8'), 'after user');
});

test('verified create is sent to trash only, never retried permanently or after edits', async t => {
  const { file, undo, record, deletions } = harness(t);
  const f = file('new', 'created');
  const change = { ...edit(f, '', 'created'), status: 'A' };
  const receipt = { type: 'create', filePath: f, content: 'created' };
  for (const result of [undefined, { ...receipt, type: 'update' }, { ...receipt, filePath: 'other' }]) {
    assert.equal((await undo(record(change, result))).status, 'conflict');
  }
  assert.deepEqual(deletions, []);
  record(change, receipt);
  assert.equal((await undo(change)).status, 'conflict');
  assert.deepEqual(deletions, []);
  fs.unlinkSync(f);
  record(change, receipt, false, () => fs.writeFileSync(f, 'created'));
  assert.equal((await undo(change)).status, 'failed');
  assert.deepEqual(deletions, [true]);
  fs.writeFileSync(f, 'created and edited');
  assert.equal((await undo(change)).status, 'conflict');
  assert.deepEqual(deletions, [true]);
  assert.equal(fs.readFileSync(f, 'utf8'), 'created and edited');
});

test('batch results include each failed target and refresh leaves dirty files untouched', async t => {
  const { file, applyEdit, undo, docs } = harness(t);
  const files = ['a', 'b', 'c'].map(name => applyEdit(edit(file(name, 'before'))));
  docs.push({ uri: { fsPath: files[1].filePath, scheme: 'file' }, isDirty: true, version: 2 });
  const result = await undo({ files });
  assert.equal(result.requestId, 'request');
  assert.equal(result.success, false);
  assert.equal(result.count, 2);
  assert.deepEqual(result.results.map(r => r.status), ['success', 'conflict', 'success']);
  assert.deepEqual(files.map(f => fs.readFileSync(f.filePath, 'utf8')), ['before', 'after', 'before']);
  assert.match(result.results[1].error, /unsaved/i);
});

test('document version and disk are checked again immediately before replacing', async t => {
  const { file, applyEdit, undo, docs, project } = harness(t);
  const f = file('concurrent', 'before');
  const change = applyEdit(edit(f));
  let version = 1;
  docs.push({ uri: { fsPath: f, scheme: 'file' }, isDirty: false, get version() { return version++; } });
  assert.equal((await undo(change)).status, 'conflict');
  assert.equal(fs.readFileSync(f, 'utf8'), 'after');
  docs.length = 0;
  version = 1;
  docs.push({ uri: { fsPath: f, scheme: 'file' }, isDirty: false,
    get version() { if (++version === 3) fs.writeFileSync(f, 'from another editor'); return 1; } });
  assert.equal((await undo(change)).status, 'conflict');
  assert.equal(fs.readFileSync(f, 'utf8'), 'from another editor');
  assert.deepEqual(fs.readdirSync(project), ['concurrent']);
});

test('an ambiguous preview uses read-only virtual documents and never writes the working tree', async t => {
  const { file, project } = harness(t);
  const f = file('repeat', 'after after');
  const providers = new Map();
  const previews = [];
  const vscode = {
    Uri: { from: parts => parts, file: fsPath => ({ fsPath, scheme: 'file' }) },
    workspace: {
      workspaceFolders: [{ uri: { fsPath: project, scheme: 'file' } }],
      registerTextDocumentContentProvider: (scheme, provider) => providers.set(scheme, provider),
      onDidCloseTextDocument: () => undefined,
      textDocuments: [],
      fs: { writeFile: () => assert.fail('must not write preview files') },
    },
    commands: { executeCommand: async (command, left, right) => previews.push({ command, left, right }) },
    window: { showWarningMessage: () => {} },
  };
  const { DiffService } = loadHost('src/bridge/services/DiffService.ts', vscode);
  await new DiffService(() => project, []).showFileChangeDiff(JSON.stringify(edit(f)));
  const [{ command, left, right }] = previews;
  assert.equal(command, 'vscode.diff');
  assert.notEqual(left.scheme, 'file');
  assert.notEqual(right.scheme, 'file');
  assert.equal(providers.get(right.scheme).provideTextDocumentContent(right), 'after after');
  assert.equal(fs.readFileSync(f, 'utf8'), 'after after');
});

test('the same Claude Edit pair reaches the host from daemon messages with or without a separate session tag', async t => {
  const { file, project, service, webview, undo } = harness(t);
  const { bridge } = bridgeFixture(project);
  for (const id of ['initial', 'resumed']) {
    const f = file(id, 'user\r\nbefore');
    bridge._fileUndo = service;
    bridge.registerWebview(webview);
    const binding = bridge._sessions.get(webview);
    binding.sessionId = id === 'initial' ? 'session' : '';
    bridge._sessions.track(id, 'send_message', binding, {});
    function message(type: string, block: object) {
      const data = { type, session_id: 'session', message: { role: type, content: [block] } };
      bridge._handleDaemonLine({ id, line: '[MESSAGE] ' + JSON.stringify(data) });
    }
    message('assistant', { type: 'tool_use', id: 'tool', name: 'Edit',
      input: { file_path: f, old_string: 'before', new_string: 'after', replace_all: false } });
    fs.writeFileSync(f, 'user\r\nafter');
    message('user', { type: 'tool_result', tool_use_id: 'tool', content: 'The file has been updated.' });
    assert.equal((await undo(edit(f))).status, 'success');
    assert.equal(fs.readFileSync(f, 'utf8'), 'user\r\nbefore');
  }
});

test('an external edit during the tool or a failed tool never authorizes undo', async t => {
  const { file, undo, record } = harness(t);
  const f = file('interrupted', 'before');
  record(edit(f), undefined, false, () => fs.writeFileSync(f, 'external after'));
  assert.equal((await undo(edit(f))).status, 'conflict');
  assert.equal(fs.readFileSync(f, 'utf8'), 'external after');
  const g = file('failed', 'before');
  record(edit(g), undefined, true, () => fs.writeFileSync(g, 'after'));
  assert.equal((await undo(edit(g))).status, 'conflict');
  assert.equal(fs.readFileSync(g, 'utf8'), 'after');
});

test('no-op or delayed observations cannot reverse text already on disk', async t => {
  const { file, undo, record } = harness(t);
  const f = file('unmodified', 'user after');
  const result = await undo(record(edit(f)));
  assert.equal(result.status, 'conflict');
  assert.equal(fs.readFileSync(f, 'utf8'), 'user after');
});

test('remote sessions cannot request local trash even with a creation receipt', async t => {
  const { undo, record, project, deletions } = harness(t, 'ssh-remote');
  const f = path.join(project, 'new');
  const change = { ...edit(f, '', 'created'), status: 'A' };
  const receipt = { type: 'create', filePath: f, content: 'created' };
  record(change, receipt, false, () => fs.writeFileSync(f, 'created'));
  const result = await undo(change);
  assert.deepEqual(deletions, []);
  assert.equal(result.status, 'conflict');
  assert.match(result.error, /remote/i);
  assert.equal(fs.readFileSync(f, 'utf8'), 'created');
});

test('a malformed path has its own conflict without blocking a valid batch item', async t => {
  const { file, applyEdit, undo, project } = harness(t);
  const good = applyEdit(edit(file('valid', 'before')));
  const other = applyEdit(edit(file('other', 'before')));
  const bad = { ...other, filePath: project + '/sub/../other' };
  const result = await undo({ files: [bad, good] });
  assert.deepEqual(result.results.map(item => item.status), ['conflict', 'success']);
  assert.equal(result.results[0].filePath, bad.filePath);
  assert.equal(fs.readFileSync(other.filePath, 'utf8'), 'after');
  assert.equal(fs.readFileSync(good.filePath, 'utf8'), 'before');
});
