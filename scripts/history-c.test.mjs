import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join, dirname } from 'node:path';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

const packaged = process.argv[2];
test('preview resumes a scoped session once, preserves manual titles and does not replace it after a failed transition', async t => {
  const { bridge, vscode, children } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const target = { sessionId: 'demo-target', provider: 'claude' };
  const load = transitionToken => page.send('load_session', { ...target, transitionToken });
  const start = page.messages.length;
  assert.equal(await load('first'), true);
  const received = page.messages.slice(start).filter(m => m.type === 'callback');
  assert.deepEqual(received.map(m => m.name), [
    'updateStartupHistoryLoadState', 'sessionTransitionStarted', 'clearMessages', 'setSessionId', 'updateMessages', 'historyLoadComplete',
  ]);
  assert.equal(JSON.parse(received[0].args[0]).status,'loading');
  assert.match(received[4].args[0], /P target/);
  assert.doesNotMatch(received[4].args[0], /Q target/);
  assert.equal(await page.send('update_title', { ...target, title: 'hand-written' }), true);
  assert.equal(await page.send('update_title', { ...target, title: 'bad', provider: 'codex' }), false);
  assert.equal(page.binding().title, 'hand-written');
  assert.equal(await page.send('create_new_session', { transitionToken: 'new' }), true);
  assert.equal(await load('again'), true);
  const original = page.binding();
  assert.equal(original.title, 'hand-written');
  assert.equal(original.titleSource, 'manual');
  assert.equal(await page.send('load_session', { sessionId: 'absent', transitionToken: 'missing' }), false);
  assert.equal(page.binding(), original);
  assert.equal(page.messages.findLast(m => m.name === 'sessionTransitionFailed').args[1], 'missing');
  assert.equal(children.length, 0);
  assert.equal(await page.send('send_message', { text: 'quick' }), true);
  await waitFor('history reply', () => page.active().length === 0);
  assert.equal(page.binding().sessionId, target.sessionId);
  assert.match(page.messages.findLast(m => m.name === 'updateMessages').args[0], /离线回复/);
  assert.equal(await load('third'), true);
  const first = JSON.parse(page.messages.findLast(m => m.name === 'updateMessages').args[0])[0];
  assert.equal(first.content, 'P target', 'a resumed prompt cannot overwrite a historical user message');
});

test('a matching session ID and cwd in a symlink outside the history directory do not authorize a load', async t => {
  const { bridge, vscode, root, env } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const original = page.binding();
  const file = join(root, 'outside.jsonl');
  writeFileSync(file, JSON.stringify({ type: 'user', sessionId: 'link', cwd: join(root, 'P'),
    message: { role: 'user', content: 'outside' } }));
  const dir = join(env.CLAUDE_CONFIG_DIR, 'projects', original.cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  assert.ok(dirname(dir).startsWith(root));
  symlinkSync(file, join(dir, 'link.jsonl'));
  assert.equal(await page.send('load_session', { sessionId: 'link', transitionToken: 'untrusted' }), false);
  assert.equal(page.binding(), original);
  assert.doesNotMatch(JSON.stringify(page.messages), /outside/);
});

test('preview limits non-chat renames to a verified, unchanged native row of the current list', async t => {
  const { bridge, vscode, env } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const updates = [];
  const storage = bridge.context.globalState;
  const record = storage.update;
  storage.update = async (key, value) => { updates.push(key); await record(key, value); };
  const list = async () => {
    assert.equal(await page.send('load_history_data', 'claude'), true);
    return JSON.parse(page.messages.findLast(m => m.type === 'history_data').content);
  };
  const { listId, sessions } = await list();
  assert.ok(listId && sessions.some(row => row.sessionId === 'demo-target'));
  const rename = (sessionId, listId) => page.send('update_title', { provider: 'claude', sessionId, title: 'mine', listId });
  assert.equal(await rename('not-listed', listId), false);
  assert.equal(await rename('demo-target', undefined), false);
  assert.equal(await rename('demo-target', 'stale'), false);
  const file = join(env.CLAUDE_CONFIG_DIR, 'projects', page.binding().cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'demo-reference.jsonl');
  writeFileSync(file, JSON.stringify({ type: 'user', cwd: page.binding().cwd, sessionId: 'foreign',
    message: { role: 'user', content: 'foreign' } }));
  assert.equal(await rename('demo-reference', listId), false);
  const refreshed = await list();
  assert.equal(await rename('demo-reference', refreshed.listId), false);
  assert.deepEqual(updates, []);
  assert.equal(await rename('demo-target', refreshed.listId), true);
  assert.equal(updates.length, 1);
});

test('selecting the open conversation keeps the same pending approval, revision and process', async t => {
  const { bridge, vscode, children } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const target = { provider: 'claude', sessionId: 'demo-target' };
  assert.ok(await page.send('load_session', { ...target, transitionToken: 'start' }));
  assert.ok(await page.send('send_message', { text: 'approve' }));
  await waitFor('approval', () => page.dialogs().length);
  const [dialog] = page.dialogs();
  const original = page.binding();
  const [id] = page.active();
  assert.equal(await page.send('load_session', target), true);
  assert.equal(page.binding(), original);
  assert.deepEqual(page.active(), [id]);
  assert.equal(bridge._daemons.pid(original), children[0].pid);
  assert.equal(page.messages.findLast(m => m.type === 'bridge_result').nextRevision, undefined);
  assert.ok(await page.send('permission_decision', { ...dialog, allow: false }));
  await waitFor('decision', () => !page.active().length);
});

test('image markers cannot disclose unrelated files through Claude history', async t => {
  const { bridge, vscode, root, env } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const { cwd } = page.binding();
  const file = join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'markers.jsonl');
  const paths = [join(root, 'outside.png'), join(cwd, 'link.png'), join(cwd, 'not-image.png'), join(cwd, 'inside.png')];
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  writeFileSync(paths[0], Buffer.concat([png, Buffer.from('outside')]));
  symlinkSync(paths[0], paths[1]);
  writeFileSync(paths[2], 'not an image');
  writeFileSync(paths[3], png);
  const content = paths.map((path, i) => '[Image #' + (i + 1) + ': ' + path + ']').join('\n');
  writeFileSync(file, JSON.stringify({ cwd, type: 'user', sessionId: 'markers', message: { role: 'user', content } }));
  assert.ok(await page.send('load_session', { sessionId: 'markers', transitionToken: 'images' }));
  const [row] = JSON.parse(page.messages.findLast(m => m.name === 'updateMessages').args[0]);
  const images = row.raw.message.content.filter(block => block.type === 'image');
  assert.deepEqual(images.map(block => block.source.data), [png.toString('base64')]);
  assert.ok(row.content.includes(paths[0]));
});

test('custom working directory belongs to the requesting page for history, resume and launch', async t => {
  const { bridge, vscode, root, env, allowedCwds } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const cwd = join(root, 'P', 'child');
  mkdirSync(cwd);
  allowedCwds.add(cwd);
  const dir = join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir);
  const sessionId = 'child-session';
  writeFileSync(join(dir, sessionId + '.jsonl'), JSON.stringify({ sessionId, cwd, type: 'user',
    message: { role: 'user', content: 'child only' } }));
  const child = openPage(bridge, { provider: 'claude', cwd });
  const active = openPage(bridge);
  await child.reload();
  await active.reload();
  assert.equal(await child.send('load_history_data', 'claude'), true);
  const list = JSON.parse(child.messages.findLast(m => m.type === 'history_data').content);
  assert.deepEqual(list.sessions.map(row => row.sessionId), [sessionId]);
  assert.equal(await active.send('load_session', { sessionId, transitionToken: 'wrong' }), false);
  assert.equal(await child.send('load_session', { sessionId, transitionToken: 'own' }), true);
  assert.equal(child.binding().cwd, cwd);
  allowedCwds.delete(join(root, 'P'));
  assert.equal(await child.send('send_message', { text: 'quick' }), true);
  await waitFor('child reply', () => !child.active().length);
  assert.equal(child.binding().sessionId, sessionId);
});

test('Claude replay restores prompt attachments but leaves quoted images in commands, summaries and replies', async t => {
  const { bridge, vscode, env } = activatePreview(t, packaged);
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const { cwd } = page.binding();
  const sessionId = 'quoted-images';
  const file = join(env.CLAUDE_CONFIG_DIR, 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), sessionId + '.jsonl');
  const image = join(cwd, 'sample image.png');
  const bytes = Buffer.from('89504e470d0a1a0a', 'hex');
  writeFileSync(image, bytes);
  const marker = '[Image #1: ' + image + ']';
  const missing = '[Image #2: ' + join(cwd, 'missing.png') + ']';
  const command = '<command-name>/compact</command-name>\n<command-message>compact</command-message>\n'
    + '<command-args>\n' + marker + '\n</command-args>';
  const input = [
    { type: 'user', message: { role: 'user', content: marker + '\r\n' + missing + '\r\ncaption' } },
    { type: 'user', message: { role: 'user', content: command } },
    { type: 'assistant', message: { role: 'assistant', content: marker } },
    { type: 'user', isCompactSummary: true, message: { role: 'user', content: marker } },
  ];
  writeFileSync(file, input.map(row => JSON.stringify({ cwd, sessionId, ...row })).join('\n'));
  assert.equal(await page.send('load_session', { sessionId, provider: 'claude', transitionToken: 'images' }), true);
  const preview = JSON.parse(page.messages.findLast(m => m.name === 'updateMessages').args[0]);
  for (const rows of [preview, bridge._historyService.readSessionMessages(sessionId)]) {
    assert.deepEqual(rows[0].raw.message.content, [
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: bytes.toString('base64') } },
      { type: 'text', text: missing + '\ncaption' },
    ]);
    assert.deepEqual(rows.slice(1).map(row => row.raw.message), input.slice(1).map(row => row.message));
  }
});
