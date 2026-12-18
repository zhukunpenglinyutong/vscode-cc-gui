import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

async function review(t, provider = 'claude') {
  const { bridge, vscode, root } = activatePreview(t, process.env.CCGUI_PACKAGED);
  const calls = [];
  vscode.workspace.isTrusted = true;
  vscode.Uri.from = uri => uri;
  vscode.commands.executeCommand = (...args) => calls.push(args);
  const page = openPage(bridge, { provider });
  await page.reload();
  const paths = ['one.txt', 'two.txt'].map(filePath => join(root, 'P', filePath));
  const files = paths.map((filePath, index) => ({ filePath, status:'M',
    operations:[{ oldString:'old', newString:'new', toolUseId:'edit-' + index }] }));
  const read = index => readFileSync(paths[index], 'utf8');
  for (const path of paths) writeFileSync(path, 'mine\nnew\n');
  return { ...page, files, read, vscode, bridge, calls };
}

for (const provider of ['claude','opencode','codex']) {
  test(provider + ' opens both sides of an untracked modification as read-only snapshots', async t => {
    const { send, files, read, vscode, calls, bridge } = await review(t, provider);
    assert.equal(await send('show_editable_diff', files[0]), true);
    const [command, before, after] = calls.at(-1);
    assert.equal(command, 'vscode.diff');
    assert.equal(before.scheme, 'ccgui-diff');
    assert.equal(after.scheme, 'ccgui-diff');
    assert.equal(bridge._diffService.snapshots.get(before.query), 'mine\nold\n');
    assert.equal(bridge._diffService.snapshots.get(after.query), 'mine\nnew\n');
    const count = calls.length;
    vscode.workspace.isTrusted = false;
    assert.equal(await send('show_editable_diff', files[0]), false);
    assert.equal(calls.length, count);
    assert.equal(read(0), 'mine\nnew\n');
  });
}

test('Claude undo needs a matching idle session and live tool results, including each batch item', async t => {
  const { bridge, send, read, files, messages, binding } = await review(t);
  bridge._daemons.write = (_owner, packet) => {
    bridge._handleDaemonLine({ id:packet.id, type:'accepted' });
    return true;
  };
  assert.ok(await send('send_message', { text:'change files' }));
  const [id] = bridge._sessions.ids(binding(), true);
  const emit = (type, block) => bridge._handleDaemonLine({ id,
    line:'[MESSAGE] ' + JSON.stringify({ type, message:{ content:[block] } }) });
  bridge._handleDaemonLine({ id, line:'[SESSION_ID] original' });
  for (const { filePath, operations } of files) {
    const toolId = operations[0].toolUseId;
    writeFileSync(filePath, 'mine\nold\n');
    emit('assistant', { type:'tool_use', name:'Edit', id:toolId,
      input:{ file_path:filePath, old_string:'old', new_string:'new' } });
    writeFileSync(filePath, 'mine\nnew\n');
    emit('user', { type:'tool_result', tool_use_id:toolId, content:'ok' });
  }
  const scope = { sessionId:'original', provider:'claude' };
  const undo = patch => send('undo_file_changes', { ...scope, ...files[0], ...patch });
  await undo({ requestId:'busy' });
  assert.equal(read(0), 'mine\nnew\n');
  bridge._handleDaemonLine({ id, done:true, success:true });
  await undo({ requestId:'wrong', sessionId:'other' });
  await undo({ requestId:'forged', operations:[{ ...files[0].operations[0], toolUseId:'other' }] });
  assert.equal(read(0), 'mine\nnew\n');
  writeFileSync(files[1].filePath, 'external\nnew\n');
  assert.ok(await send('undo_all_file_changes', { ...scope, requestId:'batch', files }));
  const receipt = JSON.parse(messages.findLast(m => m.type === 'undo_all_file_result').content);
  assert.equal(receipt.requestId, 'batch');
  assert.deepEqual(receipt.results.map(r => r.status), ['success','conflict']);
  assert.equal(read(0), 'mine\nold\n');
  assert.equal(read(1), 'external\nnew\n');
});
