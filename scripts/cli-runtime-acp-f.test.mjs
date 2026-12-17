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

test('Grok blocks stale notifications and reopens the native session after each permission change',async t=>{
  const {bridge,vscode,env} = activatePreview(t,packaged,false,installCliF);
  vscode.workspace.isTrusted = true;
  const page = await open(bridge,'grok');
  assert.equal(await page.chat('image','grok-4','YQ=='),true);
  await waitFor('image',()=>!page.active().length);
  const sid = page.binding().sessionId;
  for (const mode of ['default','acceptEdits','default']) {
    assert.equal(await page.send('set_mode',mode),true);
    assert.equal(await page.send('send_message',{text:'continue',model:'grok-4'}),true);
    await waitFor('Grok response',()=>!page.active().length);
    assert.equal(page.binding().sessionId,sid);
  }
  assert.doesNotMatch(JSON.stringify(page.messages),/late-frame/);
  const rows = readFileSync(join(env.HOME,'fixture.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.find(row=>row.op==='prompt').image,true);
  assert.equal(rows.filter(row=>row.op==='resume' && row.sessionId===sid).length,2);
  assert.equal(await page.send('get_grok_plan_usage',''),true);
  const quota = page.messages.findLast(item=>item.name==='updateGrokPlanUsage');
  assert.equal(JSON.parse(quota.args[0]).capacity_pct,27);
  assert.equal(await page.send('send_message',{text:'no fallback',model:'unavailable'}),false);
  assert.equal(page.binding().sessionId,sid);
});

test('ZCode routes the app-server tool approval to its own active session',async t=>{
  const {bridge,vscode,env} = activatePreview(t,packaged,false,installCliF);
  vscode.workspace.isTrusted = true;
  const page = await open(bridge,'zcode');
  assert.equal(await page.chat('approve','sample','YQ=='),true);
  await waitFor('ZCode tool',()=>page.dialogs().length===1);
  const {channelId,dialogToken} = page.dialogs()[0];
  assert.equal(await page.send('permission_decision',{channelId,dialogToken,allow:false}),true);
  await waitFor('ZCode decision',()=>!page.active().length);
  const rows = readFileSync(join(env.HOME,'fixture.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(rows.find(row=>row.op==='prompt').image,true);
  assert.equal(rows.find(row=>row.op==='zcode-decision').decision,'deny');
});
