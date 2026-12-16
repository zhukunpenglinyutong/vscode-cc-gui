import test from 'node:test';
import assert from 'node:assert/strict';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

export async function codexPage(bridge) {
  const page = openPage(bridge);
  await page.reload();
  assert.equal(await page.send('create_new_session', {provider:'codex',transitionToken:'choose'}), true);
  assert.equal(page.binding().provider, 'codex');
  return page;
}
test('native turn survives reload, rejects a second writer, stops only its turn and resumes', async t => {
  const { bridge, vscode, children } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  assert.equal(await p.send('codex_preconnect'), true);
  assert.equal(await p.send('send_message', { text: 'hold', model:'gpt-5.4', clientMessageId:'c1' }), true);
  await waitFor('partial output', () => JSON.stringify(p.messages).includes('等待停止'));
  const id = p.binding().sessionId;
  assert.ok(id);
  const q = await codexPage(bridge);
  q.binding().sessionId = id;
  assert.equal(await q.send('send_message', {text:'wrong writer'}), false);
  assert.equal(await p.send('codex_release_thread'), false);
  assert.equal(await p.send('create_new_session', {provider:'claude'}), false);
  assert.equal(children.length,1);
  const old = p.active()[0];
  await p.reload();
  assert.equal(p.active()[0], old);
  assert.equal(await p.send('codex_abort_turn'), true);
  await waitFor('stop', () => !p.active().length);
  assert.equal(await p.send('send_message', {text:'duplicate', clientMessageId:'c1'}), false);
  assert.equal(await p.send('send_message', {text:'hello'}), true);
  await waitFor('done', () => !p.active().length);
  assert.equal(p.binding().sessionId,id);
  assert.match(JSON.stringify(p.messages), /离线回复/);
  assert.doesNotMatch(JSON.stringify(q.messages), /离线回复/);
  assert.equal(await p.send('codex_release_thread'), true);
  assert.equal(await q.send('send_message', {text:'resumed'}), true);
  await waitFor('resumed', () => !q.active().length);
  assert.equal(q.binding().sessionId,id);
  assert.match(JSON.stringify(q.messages), /离线回复/);
});

test('stale generations, wrong channels and delayed terminals cannot end a later Codex turn or move to Claude', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const other = openPage(bridge);
  await other.reload();
  assert.ok(await other.send('send_message', {text:'hold'}));
  assert.ok(await p.send('send_message', {text:'hold'}));
  const owner = p.binding();
  const native = bridge._codex;
  const state = native.runtimes.get(owner);
  const previous = p.active()[0];
  assert.ok(await p.send('interrupt_session'));
  await waitFor('stop', () => !p.active().length);
  assert.ok(await p.send('send_message', {text:'hold'}));
  const event = {provider:'codex', kind:'operationDone', channelId:owner.panelId, sessionEpoch:state.epoch,
    runtimeGeneration:state.generation, threadId:owner.sessionId, clientOperationId:state.active.operationId,
    turnId:state.active.turnId, payload:{outcome:'completed'}};
  const n = p.messages.filter(m=>m.name === 'onCodexRuntimeEvent').length;
  for (const extra of [{sessionEpoch:'other'}, {runtimeGeneration:state.generation-1}, {channelId:'wrong'},
    {threadId:'other'}, {turnId:'stale'}, {clientOperationId:'previous'}]) {
    native.packet(owner,{event:'codex_event',details:{...event,...extra}});
  }
  native.packet(owner,{id:previous,done:true,success:true});
  assert.equal(p.messages.filter(m=>m.name === 'onCodexRuntimeEvent').length,n);
  assert.equal(await native.abort(owner,previous),false);
  assert.equal(p.active().length,1);
  assert.equal(other.active().length,1);
  assert.ok(await p.send('codex_abort_turn'));
  assert.ok(await other.send('interrupt_session'));
});

test('lost native process keeps an unacknowledged prompt available without replaying it', async t => {
  const {bridge,vscode,children} = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = await codexPage(bridge);
  const send = p.send('send_message',{text:'hold',clientMessageId:'unique'});
  await waitFor('child',()=>children.length === 1);
  children[0].kill('SIGKILL');
  assert.equal(await send,false);
  await p.reload();
  assert.equal(p.active().length,0);
  assert.equal(children.length,1);
  assert.equal(await p.send('send_message',{text:'hello',clientMessageId:'unique'}),true);
  await waitFor('retry',()=>!p.active().length);
  assert.equal(children.length,2);
});
