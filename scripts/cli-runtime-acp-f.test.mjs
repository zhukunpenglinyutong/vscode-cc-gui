import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';
import { installCliF } from './test/cli-f.mjs';

const packaged = process.argv[2];

async function open(bridge,provider) {
  const page = openPage(bridge);
  await page.reload();
  assert.equal(await page.send('create_new_session',{provider,transitionToken:'open-'+provider}),true);
  return page;
}

test('Grok asks once through the real daemon, denies a tool after reload, ZCode rejects auth and fences prior events',async t=>{
  const {bridge,vscode,env} = activatePreview(t,packaged,false,installCliF);
  vscode.workspace.isTrusted = true;
  const p = await open(bridge,'grok'), q = await open(bridge,'zcode');
  assert.equal(await p.send('send_message',{text:'ask'}),true);
  await waitFor('Grok question',()=>p.messages.some(e=>e.name==='showAskUserQuestionDialog'));
  const [ask] = p.messages.filter(e=>e.name==='showAskUserQuestionDialog').map(e=>JSON.parse(e.args[0]));
  assert.equal(ask.questions[0].id,'q');
  const answer = {requestId:ask.requestId,dialogToken:ask.dialogToken,answers:{q:'Yes'}};
  assert.equal(await q.send('ask_user_question_response',answer),false);
  assert.equal(await p.send('ask_user_question_response',answer),true);
  assert.equal(await p.send('ask_user_question_response',answer),false);
  await waitFor('Grok answer',()=>!p.active().length);
  assert.equal(await q.send('send_message',{text:'auth-fail'}),false);
  assert.equal(q.active().length,0);
  assert.equal(q.binding().sessionId,'');
  assert.equal(await q.send('send_message',{text:'online'}),true);
  await waitFor('ZCode first',()=>!q.active().length);
  const sid = q.binding().sessionId;
  assert.ok(sid);
  assert.equal(await q.send('send_message',{text:'hold'}),true);
  assert.equal(await p.send('send_message',{text:'approve'}),true);
  await waitFor('Grok tool',()=>p.dialogs().length===1);
  await p.reload();
  await waitFor('Grok replay',()=>p.dialogs().length===2);
  const dialog = p.dialogs().at(-1);
  assert.equal(await p.send('permission_decision',{channelId:dialog.channelId,dialogToken:dialog.dialogToken,allow:false}),true);
  await waitFor('Grok deny',()=>!p.active().length);
  const dialogs = readFileSync(join(env.HOME,'fixture.jsonl'),'utf8').trim().split('\n')
    .map(line=>JSON.parse(line)).filter(row=>row.op==='dialog');
  assert.equal(dialogs.length,2);
  assert.equal(dialogs[0].accepted,true);
  assert.equal(dialogs[1].option,'no');
  assert.equal(q.active().length,1);
  assert.equal(await q.send('interrupt_session'),true);
  await waitFor('ZCode stop',()=>!q.active().length);
  assert.equal(q.binding().sessionId,sid);
  assert.doesNotMatch(JSON.stringify(q.messages),/late-frame|Offline\?|Grok tool/);
  assert.match(JSON.stringify(p.messages),/grok offline response/);
});
