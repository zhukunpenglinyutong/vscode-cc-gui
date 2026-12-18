import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';
import { delayedReply } from './test/delayed-reply.mjs';

const packaged = process.env.CCGUI_PACKAGED;
const added = page => page.messages.filter(m => m.name === 'addArtifactReview').map(m => JSON.parse(m.args[0]));
const receipt = ({ id, targetId, targetEpoch, annotations }, status = 'received') =>
  ({ id, targetId, targetEpoch, status, annotationIds: annotations.map(a => a.id) });

function fixture(t) {
  const host = activatePreview(t, packaged);
  const { vscode, bridge, commands, root } = host;
  const dir = join(root, 'P');
  const file = join(dir, 'example.md');
  const uri = { scheme: 'file', fsPath: file };
  let source = '# A\noriginal\nlast';
  writeFileSync(file, source);
  const document = {
    uri, version: 1, languageId: 'markdown', isClosed: false,
    getText: range => range ? source.slice(4, 12) : source,
    offsetAt: pos => pos.line === 1 ? 4 : 12,
    positionAt: offset => {
      const lines = source.slice(0, offset).split('\n');
      return { line: lines.length - 1, character: lines.at(-1).length };
    },
  };
  const selection = { start: { line: 1, character: 0 }, end: { line: 2, character: 0 }, isEmpty: false };
  const notices = [];
  const window = Object.assign(vscode.window, {
    activeTextEditor: { document, selection },
    showQuickPick: async items => items.at(-1),
    showInputBox: async () => 'review comment',
    showWarningMessage: async msg => { notices.push(msg); },
    showInformationMessage: async msg => { notices.push(msg); },
    showErrorMessage: async msg => { notices.push(msg); },
  });
  const settings = new Map();
  const runtime = vscode.workspace.getConfiguration('ccGui');
  const workspace = Object.assign(vscode.workspace, {
    isTrusted: true, getWorkspaceFolder: () => ({ uri: { scheme: 'file', fsPath: dir } }),
    textDocuments: [document],
    getConfiguration: () => ({
      get: (key, fallback) => settings.get(key) ?? runtime.get(key, fallback), inspect: () => ({}),
      update: async (key, value, target) => {
        assert.equal(target, vscode.ConfigurationTarget.Workspace);
        settings.set(key, value);
      },
    }),
  });
  vscode.Uri.file = fsPath => ({ scheme: 'file', fsPath });
  return { ...host, window, workspace, document, notices, settings, dir, file,
    edit(text) { source = text; document.version++; },
    comment: commands.get('ccGui.reviewMarkdownSelection'),
    exportDraft: commands.get('ccGui.exportMarkdownReview'),
    async ready(provider = 'claude') {
      const page = openPage(bridge, { provider });
      await page.reload();
      await page.send('artifact_review_ready');
      return page;
    },
  };
}

test('the preview routes artifact_review_ready to the owner without launching a turn', async t => {
  const { ready, children } = fixture(t);
  const page = await ready();
  const target = page.messages.find(m => m.name === 'setArtifactReviewTarget');
  assert.ok(target);
  assert.equal(JSON.parse(target.args[0]).targetId, page.binding().panelId);
  assert.equal(children.length, 0);
});

async function handoff(host, page) {
  const count = added(page).length;
  const pending = host.comment();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(added(page).length, count + 1);
  const batch = added(page).at(-1);
  assert.ok(await page.send('artifact_review_ack', receipt(batch)));
  assert.equal(await pending, true);
  return batch;
}

test('selection snapshots relocate unique text, keep one owner through duplicate acks and only replay outstanding drafts', async t => {
  const host = fixture(t);
  const p = await host.ready();
  const q = await host.ready('codex');
  host.window.showInputBox = async () => {
    host.edit('inserted\n# A\noriginal\nlast');
    return 'check /clear';
  };
  const batch = await handoff(host, q);
  assert.equal(batch.path, 'example.md');
  assert.equal(batch.documentVersion, 2);
  const [anchor] = batch.annotations;
  assert.equal(anchor.startLine, 3);
  assert.equal(anchor.endLine, 3);
  assert.equal(anchor.selectedText, 'original');
  assert.equal(anchor.comment, 'check /clear');
  assert.deepEqual(added(p), []);
  assert.ok(await q.send('artifact_review_ack', receipt(batch)));
  assert.equal(await p.send('artifact_review_ack', receipt(batch, 'removed')), false);
  assert.equal(await q.send('artifact_review_ack', { ...receipt(batch, 'removed'), annotationIds: ['other'] }), false);
  await q.reload();
  await q.send('artifact_review_ready');
  assert.deepEqual(added(q), [batch, batch]);
  assert.ok(await q.send('artifact_review_ack', receipt(batch, 'queued')));
  assert.equal(await q.send('artifact_review_ack', receipt(batch)), false);
  await q.send('artifact_review_ready');
  assert.equal(added(q).length, 2);
  assert.equal(host.children.length, 0);
  assert.deepEqual(q.active(), []);
});

for (const source of ['gone', 'original and original']) {
  test('the command rejects a missing or ambiguous selection after an edit: ' + source, async t => {
    const host = fixture(t);
    const page = await host.ready();
    host.window.showInputBox = async () => { host.edit(source); return 'check'; };
    assert.equal(await host.comment(), false);
    assert.match(host.notices.at(-1), /Select the Markdown text again/);
    assert.deepEqual(added(page), []);
    assert.equal(readFileSync(host.file, 'utf8'), '# A\noriginal\nlast');
  });
}

test('no delivery after a session switch during target selection, missing trust or a cancelled prompt', async t => {
  const host = fixture(t);
  const page = await host.ready();
  host.window.showQuickPick = async items => {
    assert.ok(await page.send('create_new_session', { provider: 'claude', transitionToken: 'fresh' }));
    return items.at(-1);
  };
  assert.equal(await host.comment(), false);
  await page.send('artifact_review_ready');
  host.workspace.isTrusted = false;
  assert.equal(await host.comment(), false);
  host.workspace.isTrusted = true;
  host.window.showInputBox = async () => undefined;
  assert.equal(await host.comment(), false);
  assert.deepEqual(added(page), []);
  assert.deepEqual(page.active(), []);
});

test('missing receipt times out and closing the owner retires pending work without a resend', async t => {
  const host = fixture(t);
  const page = await host.ready();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = host.comment();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(10001);
  assert.equal(await pending, false);
  assert.equal(await page.send('artifact_review_ack', receipt(added(page)[0])), false);
  await page.send('artifact_review_ready');
  assert.equal(added(page).length, 1);
  const closing = host.comment();
  await new Promise(resolve => setImmediate(resolve));
  host.bridge.unregisterWebview(page.binding().webview);
  assert.equal(await closing, false);
  t.mock.timers.reset();
});

test('review settings are scoped, require a native choice and reject unknown fields', async t => {
  const host = fixture(t);
  const page = await host.ready();
  const result = () => JSON.parse(page.messages.findLast(m => m.name === 'setMarkdownReviewConfig').args[0]);
  assert.ok(await page.send('get_markdown_review_config'));
  assert.equal(result().enabled, true);
  const set = data => page.send('set_markdown_review_config', data);
  assert.equal(await set({ enabled: false }), false);
  assert.equal(await set({ enabled: false, root: 'Q' }), false);
  assert.equal(await set({ enabled: 'false' }), false);
  assert.equal(host.settings.size, 0);
  host.window.showWarningMessage = async (_text, _options, action) => action;
  assert.ok(await set({ enabled: false }));
  assert.equal(result().enabled, false);
  assert.equal(await host.comment(), false);
  assert.deepEqual(added(page), []);
  assert.deepEqual([...host.settings], [['markdownReview.enabled', false]]);
});

test('draft export handles cancellation, overwrite conflicts and a retry in both formats without consuming drafts', async t => {
  const host = fixture(t);
  const page = await host.ready();
  const batch = await handoff(host, page);
  const files = readdirSync(host.dir);
  host.window.showSaveDialog = async () => undefined;
  assert.equal(await host.exportDraft(), false);
  assert.deepEqual(readdirSync(host.dir), files);
  const json = join(host.dir, 'review.json');
  writeFileSync(json, 'user text');
  host.window.showSaveDialog = async () => host.vscode.Uri.file(json);
  assert.equal(await host.exportDraft(), false);
  assert.equal(readFileSync(json, 'utf8'), 'user text');
  const uri = host.vscode.Uri.file(join(host.dir, 'review-new.json'));
  host.window.showSaveDialog = async () => uri;
  assert.ok(await host.exportDraft());
  const { reviews } = JSON.parse(readFileSync(uri.fsPath, 'utf8'));
  assert.equal(reviews.length, 1);
  assert.equal(reviews[0].id, batch.id);
  if (process.platform !== 'win32') assert.equal(statSync(uri.fsPath).mode & 0o777, 0o600);
  const md = join(host.dir, 'review.md');
  host.window.showQuickPick = async items => items[0];
  host.window.showSaveDialog = async () => host.vscode.Uri.file(md);
  assert.ok(await host.exportDraft());
  assert.match(readFileSync(md, 'utf8'), /example.md.*original.*review comment/s);
  assert.ok(await page.send('artifact_review_ack', receipt(batch, 'removed')));
  assert.equal(await host.exportDraft(), false);
});

test('export reads the selected native session only, retains old files, and rejects arbitrary payloads', async t => {
  const host = fixture(t);
  const page = await host.ready();
  const original = page.binding();
  const json = join(host.dir, 'one.json');
  const md = join(host.dir, 'one.md');
  const target = { provider: 'claude', sessionId: 'demo-target', title: 'untrusted' };
  host.window.showSaveDialog = async () => host.vscode.Uri.file(json);
  assert.equal(await page.send('save_json', { content: 'x', filename: 'one.json' }), false);
  assert.equal(await page.send('export_session', { ...target, provider: 'codex' }), false);
  assert.equal(await page.send('export_session', { ...target, sessionId: '../Q' }), false);
  assert.ok(await page.send('export_session', target));
  const content = readFileSync(json, 'utf8');
  assert.match(content, /P target/);
  assert.doesNotMatch(content, /Q target|reference|untrusted/);
  assert.equal(await page.send('save_json', target), false);
  assert.equal(readFileSync(json, 'utf8'), content);
  host.window.showSaveDialog = async () => host.vscode.Uri.file(md);
  assert.ok(await page.send('save_markdown', target));
  assert.match(readFileSync(md, 'utf8'), /P target/);
  assert.equal(page.binding(), original);
  assert.deepEqual(page.active(), []);
});

test('cancelled, redirected or retired exports never write, including a switch inside the save dialog', async t => {
  const host = fixture(t);
  const page = await host.ready();
  const target = { provider: 'claude', sessionId: 'demo-target' };
  const link = join(host.dir, 'link');
  symlinkSync(join(host.root, 'Q'), link, 'junction');
  const before = readdirSync(host.dir);
  host.window.showSaveDialog = async () => undefined;
  assert.equal(await page.send('export_session', target), false);
  assert.equal(page.messages.findLast(m => m.type === 'bridge_result').code, 'cancelled');
  host.window.showSaveDialog = async () => host.vscode.Uri.file(join(link, 'redirect.json'));
  assert.equal(await page.send('export_session', target), false);
  assert.deepEqual(readdirSync(join(host.root, 'Q')), []);
  host.window.showSaveDialog = async () => {
    assert.ok(await page.send('create_new_session', { provider: 'claude', transitionToken: 'new' }));
    return host.vscode.Uri.file(join(host.dir, 'old.json'));
  };
  assert.ok(!await page.send('export_session', target));
  assert.deepEqual(readdirSync(host.dir), before);
});

test('Codex exports require project-scoped native listing and include all verified history rows', async t => {
  const host = fixture(t);
  const page = await host.ready('codex');
  const file = join(host.dir, 'native.json');
  host.window.showSaveDialog = async () => host.vscode.Uri.file(file);
  const target = { provider: 'codex', sessionId: 'codex-demo' };
  assert.equal(await page.send('save_json', target), false);
  assert.ok(await page.send('codex_native_list_threads', { requestId: 'first' }));
  assert.equal(await page.send('save_json', { ...target, sessionId: 'other' }), false);
  assert.ok(await page.send('save_json', target));
  const result = readFileSync(file, 'utf8');
  assert.match(result, /Offline history/);
  assert.match(result, /Codex P result/);
  assert.doesNotMatch(result, /Codex Q private/);
  assert.equal(page.binding().sessionId, '');
});

test('the export deadline releases the slot and a late picker cannot write after a successful retry', async t => {
  const host = fixture(t);
  const page = await host.ready();
  const target = { provider: 'claude', sessionId: 'demo-target' };
  const opened = delayedReply(), old = delayedReply();
  host.window.showSaveDialog = () => {
    opened.resolve();
    return old.promise;
  };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const blocked = page.send('save_json', target);
  await opened.promise;
  t.mock.timers.tick(28_001);
  assert.equal(await blocked, false);
  assert.equal(page.messages.findLast(m => m.type === 'bridge_result').code, 'timeout');
  t.mock.timers.reset();
  host.window.showSaveDialog = async () => host.vscode.Uri.file(join(host.dir, 'new.json'));
  assert.ok(await page.send('save_json', target));
  old.resolve(host.vscode.Uri.file(join(host.dir, 'old.json')));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(readdirSync(host.dir).filter(name => name.endsWith('.json')), ['new.json']);
});
