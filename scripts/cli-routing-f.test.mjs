import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rmSync, writeFileSync } from 'node:fs';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { repairProfile } from './test/repair-profile.mjs';

export async function setupCli(t) {
  const { root, env } = repairProfile();
  const previous = { ...process.env };
  function replace(source) {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, source);
  }
  replace({ ...env, CCGUI_OFFLINE: '1', GROK_BIN: join(root,'home','grok'), ZCODE_CLI_PATH: join(root,'home','zcode.cjs') });
  t.after(() => { replace(previous); rmSync(root, {recursive:true,force:true}); });
  writeFileSync(process.env.GROK_BIN, '#!/bin/sh\necho "grok 1.3.2"\n', {mode:0o700});
  writeFileSync(process.env.ZCODE_CLI_PATH, '');
  const workspace = { isTrusted:true, getConfiguration: () => ({ get: key => key === 'nodePath' ? process.execPath : undefined, inspect: () => ({}) }) };
  const fixture = bridgeFixture(join(root, 'P'), {}, workspace);
  const { bridge, webview, messages } = fixture;
  bridge.context.extensionPath = process.cwd();
  bridge._preview = true;
  bridge._dispatcher = bridge._createDispatcher();
  let seq = 0;
  const send = async (event, body = '', turnId) => {
    const requestId = String(++seq);
    const revision = messages.filter(item => item.type === 'binding_changed').at(-1)?.revision;
    const payload = event + ':' + (typeof body === 'string' ? body : JSON.stringify(body));
    await bridge.handleWebviewMessage({ type:'bridge', payload, requestId, epoch:1, revision, turnId }, webview);
    return messages.find(item => item.type === 'bridge_result' && item.requestId === requestId)?.success;
  };
  await bridge.handleWebviewMessage({ type:'page_open', epoch:1 }, webview);
  await send('frontend_ready');
  return { ...fixture, send, workspace, root, current: () => bridge._sessions.get(webview) };
}

test('F2 preflight protects the original conversation and confines a send to its binding', async t => {
  const { bridge, send, current, workspace, writes, messages } = await setupCli(t);
  const original = current();
  const change = (provider, transitionToken) => send('create_new_session',{provider,transitionToken});
  workspace.isTrusted = false;
  assert.equal(await change('grok','a'),false);
  workspace.isTrusted = true;
  assert.equal(await change('pi','b'),false);
  assert.equal(current(),original);
  assert.equal(await change('grok','c'),true);
  const owner = current();
  assert.equal(owner.provider,'grok');
  assert.equal(await send('set_mode','plan'),false);
  assert.equal(await send('send_message',{provider:'zcode',text:'wrong'}),false);
  assert.equal(await send('send_message',{provider:'grok',text:'bad',permissionMode:'bypassPermissions'}),false);
  assert.equal(writes.length,0);
  const pending = send('send_message',{provider:'grok',text:'a\nb',model:'grok-4.6',cliPath:'other'});
  for (let i=0; i<100 && !writes.length; i++) await new Promise(resolve => setTimeout(resolve,20));
  assert.equal(writes.length,1);
  const {id,params} = writes[0];
  assert.equal(params.cliPath,process.env.GROK_BIN);
  assert.equal(params.message,'a\nb');
  const packet = line => bridge._cli.packet(owner,{id,line});
  packet('[MESSAGE_START]');
  assert.equal(await pending,true);
  assert.equal(await change('zcode','d'),false);
  assert.equal(current(),owner);
  packet('[SESSION_ID] grok-first');
  packet('[CONTENT_DELTA] "reply"');
  packet('[MESSAGE_END]');
  bridge._cli.packet(owner,{id,done:true,success:true});
  assert.equal(owner.sessionId,'grok-first');
  assert.equal(await change('zcode','e'),true);
  packet('[CONTENT_DELTA] "late"');
  assert.equal(current().provider,'zcode');
  assert.doesNotMatch(JSON.stringify(messages),/late"/);
});
