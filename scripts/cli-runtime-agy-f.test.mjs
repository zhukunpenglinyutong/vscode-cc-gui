import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';
import { installCliF } from './test/cli-f.mjs';

const packaged = process.argv[2];
async function fixture(t, {legacy=false,fail=false} = {}) {
  const {bridge,vscode,env} = activatePreview(t,packaged,legacy,installCliF);
  if (fail) process.env.CCGUI_FAIL_SANDBOX = '1';
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  assert.equal(await page.send('create_new_session',{provider:'gemini',transitionToken:'agy'}),!legacy);
  const records = ()=>readFileSync(join(env.HOME,'fixture.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line));
  return {page,records,home:env.HOME,bridge};
}

test('Antigravity refuses an outdated agy before switching the current conversation',async t=>{
  const {page} = await fixture(t,{legacy:true});
  assert.equal(page.binding().provider,'claude');
  assert.match(JSON.stringify(page.messages),/1\.1\.15/);
  assert.equal(page.active().length,0);
});

test('Antigravity scopes the sandbox to this page and supports Auto, subagents, approval, usage and cancellation',async t=>{
  const {page,records} = await fixture(t);
  assert.equal(await page.send('set_mode','auto'),true);
  assert.equal(await page.send('set_gemini_sandbox','true'),true);
  await page.reload();
  assert.equal(await page.chat('agent','gemini-3.7-flash-high','YQ=='),true);
  await waitFor('agy subagent',()=>!page.active().length);
  const sid = page.binding().sessionId;
  assert.ok(sid);
  const [first] = records().filter(item=>item.op==='prompt');
  assert.equal(first.sandbox,true);
  assert.equal(first.image,true);
  assert.equal(first.mode,'auto');
  assert.match(JSON.stringify(page.messages),/invoke_subagent/);
  assert.match(JSON.stringify(page.messages),/subagent result/);
  assert.match(JSON.stringify(page.messages),/turnUsage/);
  assert.equal(await page.send('get_gemini_plan_usage','15'),true);
  const quota = page.messages.findLast(msg=>msg.name==='updateGeminiPlanUsage');
  assert.equal(quota.args[0],'15');
  assert.equal(JSON.parse(quota.args[1]).windows[0].remainingPercent,42);
  assert.equal(await page.send('retry_gemini_plan_usage','bad'),false);
  assert.equal(await page.send('retry_gemini_plan_usage','16'),true);
  assert.equal(page.messages.findLast(msg=>msg.name==='updateGeminiPlanUsage').args[0],'16');
  assert.equal(await page.send('set_mode','default'),true);
  assert.equal(await page.send('send_message',{text:'approve'}),true);
  await waitFor('agy approval',()=>page.dialogs().length===1);
  const {channelId,dialogToken} = page.dialogs()[0];
  assert.equal(await page.send('permission_decision',{channelId,dialogToken,allow:false}),true);
  await waitFor('agy deny',()=>!page.active().length);
  assert.equal(records().find(item=>item.op==='dialog').option,'no');
  assert.equal(await page.send('set_gemini_sandbox','false'),true);
  assert.equal(await page.send('send_message',{text:'hold'}),true);
  await waitFor('agy held prompt',()=>records().filter(item=>item.op==='prompt').length===3);
  assert.equal(records().findLast(item=>item.op==='prompt').sandbox,false);
  assert.equal(await page.send('interrupt_session'),true);
  await waitFor('agy stopped',()=>!page.active().length);
  assert.equal(page.binding().sessionId,sid);
});

test('Antigravity refuses a failed sandbox restart without any print fallback or a second prompt',async t=>{
  const {page,records} = await fixture(t,{fail:true});
  assert.equal(await page.send('send_message',{text:'normal'}),true);
  await waitFor('first turn',()=>!page.active().length);
  const id = page.binding().sessionId;
  assert.equal(await page.send('set_gemini_sandbox','true'),true);
  assert.equal(await page.send('send_message',{text:'must not run'}),false);
  assert.equal(page.active().length,0);
  assert.equal(page.binding().sessionId,id);
  assert.deepEqual(records().filter(item=>item.op==='prompt' || item.op==='print').map(item=>item.sandbox),[false]);
});

test('Antigravity pauses automatic usage queries until a manual retry confirms login', async t => {
  const {page,records,home} = await fixture(t);
  const marker = join(home, 'login-required');
  const calls = () => records().filter(row => row.op === 'usage').length;
  const result = () => JSON.parse(page.messages.findLast(row => row.name === 'updateGeminiPlanUsage').args[1]);
  writeFileSync(marker, '');
  assert.equal(await page.send('get_gemini_plan_usage', '101'), true);
  assert.equal(result().reasonCode, 'auth_required');
  unlinkSync(marker);
  assert.equal(await page.send('get_gemini_plan_usage', '102'), true);
  assert.equal(result().reasonCode, 'auth_required');
  assert.equal(calls(), 1);
  assert.equal(await page.send('retry_gemini_plan_usage', '103'), true);
  assert.equal(result().status, 'ok');
  assert.equal(await page.send('get_gemini_plan_usage', '104'), true);
  assert.equal(calls(), 3);
  assert.equal(page.active().length, 0);
});

test('Antigravity shares a login retry with a concurrent automatic quota request', async t => {
  const {page,records,home} = await fixture(t);
  const marker = join(home, 'login-required');
  writeFileSync(marker, '');
  assert.ok(await page.send('get_gemini_plan_usage', '101'));
  unlinkSync(marker);
  const accepted = await Promise.all([
    page.send('retry_gemini_plan_usage', '102'),
    page.send('get_gemini_plan_usage', '103'),
  ]);
  assert.deepEqual(accepted, [true, true]);
  assert.equal(records().filter(row => row.op === 'usage').length, 2);
  assert.ok(await page.send('get_gemini_plan_usage', '104'));
  const replies = page.messages.filter(row => row.name === 'updateGeminiPlanUsage');
  assert.deepEqual(replies.map(({args}) => [args[0], JSON.parse(args[1]).status]).sort(), [
    ['101','unavailable'], ['102','ok'], ['103','ok'], ['104','ok'],
  ]);
  assert.equal(records().filter(row => row.op === 'usage').length, 3);
});

test('a reloaded Antigravity page cannot inherit a pending quota reply from its previous document', async t => {
  const {page,bridge} = await fixture(t);
  let settle;
  const old = new Promise(resolve => { settle = resolve; });
  const probe = t.mock.method(bridge._cli, 'quota', () => old, { times:1 });
  const first = page.send('retry_gemini_plan_usage', '101');
  await waitFor('first probe', () => probe.mock.callCount() === 1);
  await page.reload();
  assert.ok(await page.send('get_gemini_plan_usage', '102'));
  settle({ status:'unavailable', reasonCode:'auth_required' });
  await first;
  assert.ok(await page.send('get_gemini_plan_usage', '103'));
  const replies = page.messages.filter(row => row.name === 'updateGeminiPlanUsage');
  assert.deepEqual(replies.map(({args}) => [args[0], JSON.parse(args[1]).status]), [['102','ok'], ['103','ok']]);
});
