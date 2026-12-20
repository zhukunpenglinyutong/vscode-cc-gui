import test from 'node:test';
import assert from 'node:assert/strict';
import {activatePreview, openPage, waitFor} from './test/runtime-c-host.mjs';

const delivered = p => p.messages.filter(m=>m.name==='onCodexRuntimeEvent')
  .map(m=>JSON.parse(m.args[0])).filter(e=>e.kind==='interactionRequested' && !e.resolved);
for (const [text, legacy] of [['approve',false],['ask',true],['async',false],['ask error',true]]) {
  test('native ' + text + ' survives reload with a fresh delivery, and settles exactly once', async t => {
    const {bridge,vscode} = activatePreview(t, process.env.CCGUI_PACKAGED, legacy);
    vscode.workspace.isTrusted = true;
    const p = openPage(bridge), q = openPage(bridge);
    for (const page of [p,q]) {
      await page.reload();
      assert.ok(await page.send('create_new_session',{provider:'codex'}));
    }
    assert.ok(await p.send('send_message',{text}));
    await waitFor('native interaction',()=>delivered(p).length);
    const first = delivered(p)[0];
    assert.ok(first.interactionKey && first.dialogToken);
    const action = text.includes('error') ? 'codex_interaction_error' : 'codex_interaction_response';
    const reply = e => ({interactionKey:e.interactionKey,dialogToken:e.dialogToken,deliverySequence:e.deliverySequence,
      result:text==='approve'?{decision:'accept'}:{answers:{[legacy?'color':'question-1']:{answers:['蓝']}}}});
    assert.equal(await q.send(action,reply(first)),false);
    await p.reload();
    assert.ok(await p.send('codex_runtime_frontend_ready',{pageGeneration:1}));
    const next = delivered(p).at(-1);
    assert.ok(next.deliverySequence > first.deliverySequence);
    assert.equal(next.payload.params.deadlineAt,first.payload.params.deadlineAt);
    assert.equal(await p.send(action,reply(first)),false);
    assert.equal(p.active().length,1);
    assert.equal(await p.send('codex_interaction_delivery_ack',{...reply(next),phase:'show'}),true);
    const results = await Promise.all([p.send(action,reply(next)),p.send(action,reply(next))]);
    assert.deepEqual(results.sort(),[false,true]);
    await waitFor('answer',()=>!p.active().length);
    assert.match(JSON.stringify(p.messages),text==='approve'? /已允许/: text.includes('error')?/问题已关闭/:legacy?/同步已回答/:/异步已回答/);
    const count = delivered(p).length;
    await p.reload();
    await p.send('codex_runtime_frontend_ready',{pageGeneration:1});
    assert.equal(delivered(p).length,count);
    assert.equal(delivered(q).length,0);
  });
}

test('an approval that arrives while the replacement page boots is replayed until resolved', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = openPage(bridge, { provider: 'codex' });
  await p.reload();
  assert.ok(await p.send('send_message', { text: 'hold' }));
  const binding = p.binding();
  const runtime = bridge._codex;
  const state = runtime.runtimes.get(binding);
  await waitFor('native turn id', () => state.active.turnId);
  const packet = (kind, payload) => runtime.packet(binding, { event: 'codex_event', details: {
    provider: 'codex', channelId: binding.panelId, sessionEpoch: state.epoch, runtimeGeneration: state.generation,
    threadId: binding.sessionId, turnId: state.active.turnId, kind, payload,
  } });
  await bridge.handleWebviewMessage({ type: 'page_open', epoch: 2 }, binding.webview);
  packet('interactionRequested', { method: 'item/commandExecution/requestApproval', rpcId: 7,
    params: { threadId: binding.sessionId, turnId: state.active.turnId, command: 'echo test' } });
  assert.equal(delivered(p).length, 0);
  assert.ok(await p.send('frontend_ready', {}, 2));
  const ready = () => p.send('codex_runtime_frontend_ready', { pageGeneration: 1 }, 2);
  assert.ok(await ready());
  assert.equal(delivered(p).length, 1);
  const { interactionKey, dialogToken, deliverySequence } = delivered(p)[0];
  assert.ok(await p.send('codex_interaction_delivery_ack', { interactionKey, dialogToken, deliverySequence, phase: 'show' }, 2));
  assert.ok(await ready());
  assert.equal(delivered(p).length, 1);
  packet('interactionResolved', { requestId: 7 });
  const close = p.messages.filter(m => m.name === 'onCodexRuntimeEvent').map(m => JSON.parse(m.args[0]))
    .find(e => e.interactionKey === interactionKey && e.resolved);
  assert.ok(close);
  assert.equal(await p.send('codex_interaction_response', { interactionKey, dialogToken, deliverySequence,
    result: { decision: 'accept' } }, 2), false);
  assert.ok(await p.send('codex_abort_turn', {}, 2));
});

test('Auto Edit ignores replay of a resolved command but still presents new approvals', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = openPage(bridge, { provider:'codex' });
  await p.reload();
  assert.ok(await p.send('send_message', { text:'hold', permissionMode:'acceptEdits' }));
  const binding = p.binding();
  const runtime = bridge._codex;
  const state = runtime.runtimes.get(binding);
  await waitFor('native turn id', () => state.active.turnId);
  const threadId = binding.sessionId, turnId = state.active.turnId;
  const packet = (kind, payload) => runtime.packet(binding, { event:'codex_event', details:{
    provider:'codex', channelId:binding.panelId, sessionEpoch:state.epoch, runtimeGeneration:state.generation,
    threadId, turnId, itemId:'cmd', kind, payload,
  } });
  const ask = rpcId => packet('interactionRequested', { method:'item/commandExecution/requestApproval', rpcId,
    params:{ threadId, turnId, itemId:'cmd', command:'echo example' } });
  packet('commandExecutionUpdated', { item:{ id:'cmd', command:'echo example' } });
  assert.equal(delivered(p).length, 0);
  ask(15);
  ask(15);
  assert.equal(delivered(p).length, 1);
  packet('interactionResolved', { requestId:15 });
  const close = p.messages.filter(m => m.name === 'onCodexRuntimeEvent')
    .map(m => JSON.parse(m.args[0])).find(e => e.resolved);
  assert.ok(await p.send('codex_interaction_delivery_ack', { interactionKey:close.interactionKey,
    dialogToken:close.dialogToken, deliverySequence:close.deliverySequence, phase:'close' }));
  ask(15);
  assert.equal(delivered(p).length, 1);
  ask(16);
  assert.equal(delivered(p).length, 2);
  assert.notEqual(delivered(p)[1].interactionKey, close.interactionKey);
  assert.equal(delivered(p)[1].payload.params.command, 'echo example');
  const { interactionKey, dialogToken, deliverySequence } = delivered(p)[1];
  const offline = t.mock.method(bridge._daemons, 'write', () => false);
  assert.equal(await p.send('codex_interaction_response', { interactionKey, dialogToken, deliverySequence,
    result:{ decision:'decline' } }), false);
  offline.mock.restore();
  ask(16);
  assert.equal(delivered(p).length, 3, 'an unconfirmed response must not suppress a native retry');
  assert.notEqual(delivered(p)[2].interactionKey, interactionKey);
  assert.ok(await p.send('codex_abort_turn'));
});

test('child approval requires verified ancestry and cannot take over the root turn', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = openPage(bridge, { provider: 'codex' });
  await p.reload();
  assert.ok(await p.send('send_message', { text: 'hold' }));
  const binding = p.binding();
  const state = bridge._codex.runtimes.get(binding);
  const root = binding.sessionId;
  const packet = (kind, turnId, payload, rootThreadId = root) => bridge._codex.packet(binding, {
    event: 'codex_event', details: { provider: 'codex', channelId: binding.panelId, sessionEpoch: state.epoch,
      runtimeGeneration: state.generation, threadId: 'child', rootThreadId, turnId, kind, payload },
  });
  const ask = turnId => packet('interactionRequested', turnId, { rpcId: turnId,
    method: 'item/commandExecution/requestApproval', params: { turnId, threadId: 'child', command: 'echo test' } });
  packet('turnStarted', 'child-turn', {}, 'child');
  packet('threadRelationVerified', null, { parentThreadId: 'unrelated' });
  ask('child-turn');
  packet('threadRelationVerified', null, { parentThreadId: root });
  ask('wrong-turn');
  assert.equal(delivered(p).length, 0);
  ask('child-turn');
  assert.equal(delivered(p).length, 1);
  assert.equal(delivered(p)[0].threadId, 'child');
  packet('orphanTurnTerminal', 'child-turn', {});
  assert.equal(p.active().length, 1);
  assert.equal(binding.sessionId, root);
  assert.ok(await p.send('codex_abort_turn'));
});

test('MCP form replies preserve only the nested metadata supplied by this server', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = openPage(bridge, { provider: 'codex' });
  await p.reload();
  assert.ok(await p.send('send_message', { text: 'mcp-form' }));
  await waitFor('native form', () => delivered(p).length);
  const { interactionKey, dialogToken, deliverySequence } = delivered(p)[0];
  const answer = fixture => p.send('codex_interaction_response', { interactionKey, dialogToken, deliverySequence,
    result: { action: 'decline', _meta: { fixture } } });
  assert.equal(await answer(2), false);
  assert.equal(await answer(1), true);
  await waitFor('form completion', () => !p.active().length);
  assert.match(JSON.stringify(p.messages), /MCP answered/);
});

test('a late async reply returns exactly one follow-up for the same thread', async t => {
  const { bridge, vscode } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const p = openPage(bridge, { provider: 'codex' });
  await p.reload();
  assert.ok(await p.send('send_message', { text: 'async late' }));
  await waitFor('question after turn', () => !p.active().length && delivered(p).length);
  const { interactionKey, dialogToken, deliverySequence } = delivered(p)[0];
  const answer = () => p.send('codex_interaction_response', { interactionKey, dialogToken, deliverySequence,
    result: { answers: { 'question-1': { answers: ['蓝'] } } } });
  assert.ok(await answer());
  assert.equal(await answer(), false);
  const replies = p.messages.filter(m => m.name === 'onCodexInteractionResponse')
    .map(m => JSON.parse(m.args[0])).filter(r => r.followUp);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].followUp.threadId, p.binding().sessionId);
  assert.match(replies[0].followUp.text, /蓝/);
});
