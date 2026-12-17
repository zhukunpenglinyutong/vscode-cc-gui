import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { installCliF } from './test/cli-f.mjs';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

test('G+ settings sections reply only to the initiating page and reject expired evidence', async t => {
  const { bridge, vscode, root } = activatePreview(t,process.env.CCGUI_PACKAGED,false,installCliF);
  vscode.workspace.isTrusted=true;
  vscode.workspace.workspaceFolders=[{uri:{scheme:'file',fsPath:join(root,'P')}}];
  vscode.workspace.textDocuments=[];
  const a=openPage(bridge),b=openPage(bridge);
  await a.reload();
  await b.reload();
  const catalog=[
    ['basic_settings',{key:'read'}],
    ['managed_sdk',{action:'read'}],
    ['advanced_settings',{key:'read',tab:'commit'}],
    ['provider_settings',{engine:'claude',action:'read'}],
    ['ecosystem_settings',{tab:'prompts',scope:'project',engine:'claude',action:'list'}],
  ];
  for(const [event,data] of catalog) {
    const requestId=event+'-probe';
    assert.ok(await a.send(event,{...data,requestId}),event);
    const matched=m=>m.type===event+'_result' && m.requestId===requestId;
    const result=a.messages.findLast(matched);
    assert.ok(result,event);
    assert.ok(result.ok===true || result.success===true || result.status==='success',event+' '+(result.code || result.status));
    assert.doesNotMatch(JSON.stringify(result),/demo-only|OPENAI_API_KEY|ANTHROPIC_AUTH_TOKEN/);
    if(event==='managed_sdk'){
      assert.equal(result.offline,true);
      assert.equal(result.version,'0.3.311');
      await a.send(event,{action:'remove',requestId:'remove',revision:result.revision});
      assert.equal(a.messages.findLast(m=>m.type==='managed_sdk_result').status,'offline');
    }
    assert.ok(!b.messages.some(matched));
  }
  const before=a.messages.findLast(m=>m.type==='basic_settings_result');
  await a.reload();
  await a.send('basic_settings',{requestId:'stale',key:'streamingEnabled',value:false,revision:before.revision});
  const stale=a.messages.findLast(m=>m.type==='basic_settings_result' && m.requestId==='stale');
  assert.ok(stale && stale.ok===false && stale.reason==='conflict');
});
