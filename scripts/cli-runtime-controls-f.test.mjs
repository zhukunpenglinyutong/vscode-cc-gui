import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';
import { installCliF, startDshF } from './test/cli-f.mjs';

const packaged = process.argv[2];
function fixture(t, legacy = false) {
  const {bridge,vscode,env,root} = activatePreview(t,packaged,legacy,installCliF);
  vscode.workspace.isTrusted = true;
  let seq = 0;
  async function open(provider) {
    const page = openPage(bridge);
    await page.reload();
    assert.equal(await page.send('create_new_session',{provider,transitionToken:'new-'+(++seq)}),true);
    return page;
  }
  const records = ()=>readFileSync(join(env.HOME,'fixture.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  return {open, env, root, records};
}

test('DSH interrupts one session without closing or repurposing the shared host',async t=>{
  const {open,env,root} = fixture(t);
  const close = await startDshF(env.HOME,join(root,'P'));
  t.after(close);
  const a = await open('dsh'), b = await open('dsh');
  for (const page of [a,b]) assert.equal(await page.send('send_message',{text:'quiet hold'}),true);
  const first = a.binding().sessionId, second = b.binding().sessionId;
  assert.ok(first && second && first!==second);
  assert.equal(await a.send('interrupt_session'),true);
  await waitFor('first DSH stop',()=>!a.active().length);
  assert.deepEqual(close.cancelled,[first]);
  assert.equal(b.active().length,1);
  assert.equal(await a.send('set_dsh_preset','code'),true);
  await a.reload();
  assert.equal(await a.send('send_message',{text:'must not fallback',dshPreset:'code'}),false);
  assert.equal(b.active().length,1);
  assert.deepEqual(close.prompts,[first,second]);
  assert.equal(await b.send('interrupt_session'),true);
  await waitFor('second DSH stop',()=>!b.active().length);
  assert.deepEqual(close.cancelled,[first,second]);
  assert.equal(await b.send('send_message',{text:'again'}),true);
  await waitFor('DSH follow up',()=>!b.active().length);
  assert.equal(b.binding().sessionId,second);
});

test('OMP submits two fields by id and scopes approval mode across reload',async t=>{
  const {open,records} = fixture(t);
  const page = await open('omp');
  const other = await open('omp');
  assert.equal(await page.send('send_message',{text:'form'}),true);
  const question = ()=>page.messages.find(e=>e.name==='showAskUserQuestionDialog');
  await waitFor('OMP form',question);
  const {requestId,dialogToken,questions} = JSON.parse(question().args[0]);
  assert.equal(questions.length,2);
  const answers = {[questions[0].id]:'offline',[questions[1].id]:'Boston'};
  assert.equal(await other.send('ask_user_question_response',{requestId,dialogToken,answers}),false);
  assert.equal(await page.send('ask_user_question_response',{requestId,dialogToken,answers}),true);
  await waitFor('OMP form result',()=>!page.active().length);
  assert.deepEqual(records().find(item=>item.op==='form')?.fields,['name','city']);
  assert.equal(await page.send('set_omp_approval_mode','always-ask'),true);
  await page.reload();
  for (const p of [page,other]) {
    assert.equal(await p.send('send_message',{text:'next turn'}),true);
    await waitFor('OMP response',()=>!p.active().length);
  }
  const modes = records().filter(item=>item.op==='prompt').map(item=>item.mode);
  assert.equal(modes[1],'always-ask');
  assert.equal(modes[0],modes[2]);
});

for (const binary of ['minimax','mcode']) {
  test(binary+' accepts a multiline image turn through a path with spaces',async t=>{
    const {open,records} = fixture(t,binary==='minimax');
    const page = await open('minimax');
    assert.equal(await page.chat('one\n二','offline/sample','YQ=='),true);
    await waitFor('MiniMax reply',()=>!page.active().length);
    const [prompt] = records().filter(item=>item.op==='prompt');
    assert.equal(prompt.binary,binary);
    assert.equal(prompt.multiline,true);
    assert.equal(prompt.image,true);
    assert.ok(page.binding().sessionId);
  });
}
