import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';
import { installCliF } from './test/cli-f.mjs';

const packaged = process.argv[2];

test('Kimi, OpenCode and Pi attach images, resume exact ids and stop only the selected turn',async t=>{
  const {bridge,vscode,env} = activatePreview(t,packaged,false,installCliF);
  vscode.workspace.isTrusted = true;
  const pages = [];
  const prompts = binary=>readFileSync(join(env.HOME,'fixture.jsonl'),'utf8').trim().split('\n')
    .map(line=>JSON.parse(line)).filter(entry=>entry.binary===binary && entry.op==='prompt');

  for (const provider of ['kimi','opencode','pi']) {
    const page = openPage(bridge);
    pages.push(page);
    await page.reload();
    assert.equal(await page.send('create_new_session',{provider,transitionToken:'new-'+provider}),true);
    assert.equal(await page.chat('line 1\n第二行','offline/sample','YQ=='),true);
    await waitFor(provider+' image',()=>!page.active().length);
    const sid = page.binding().sessionId;
    assert.ok(sid);
    assert.match(JSON.stringify(page.messages),new RegExp(provider+' offline response'));
    assert.equal(prompts(provider)[0].image,true);
    assert.equal(prompts(provider)[0].multiline,true);
    assert.equal(await page.send('send_message',{text:'hold'}),true);
    assert.equal(prompts(provider)[1].sessionId,sid);
    await page.reload();
    assert.equal(page.binding().sessionId,sid);
    assert.equal(page.active().length,1);
  }
  const [kimi,code,pi] = pages;
  assert.equal(await pi.send('interrupt_session'),true);
  await waitFor('Pi stopped',()=>!pi.active().length);
  assert.equal(await pi.send('send_message',{text:'crash'}),true);
  await waitFor('Pi failed',()=>!pi.active().length);
  assert.match(JSON.stringify(pi.messages),/CLI request failed/);
  for (const page of [kimi,code]) {
    assert.equal(page.active().length,1);
    assert.doesNotMatch(JSON.stringify(page.messages),/CLI request failed|pi offline response/);
    assert.equal(await page.send('interrupt_session'),true);
    await waitFor('channel stop',()=>!page.active().length);
  }
  assert.equal(await pi.send('send_message',{text:'retry'}),true);
  await waitFor('manual retry',()=>!pi.active().length);
  assert.equal(prompts('pi').length,4);
});
