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
