import test from 'node:test';
import assert from 'node:assert/strict';
import { launchOptions } from './test/launch-options.mjs';
import { seedSettings } from './test/settings-profile.mjs';
import { join,resolve } from 'node:path';
import { installCliF } from './test/cli-f.mjs';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';
import { rmSync, writeFileSync } from 'node:fs';
import { repairProfile } from './test/repair-profile.mjs';
import manifest from '../package.json' with { type: 'json' };

test('G+ uses the current package and includes the offline legacy fixtures', t => {
  const { root } = repairProfile();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const vsix = resolve(root, `${manifest.name}-${manifest.version}.vsix`);
  assert.throws(() => launchOptions(['--center'], root), /npm run package/);
  writeFileSync(vsix, 'fixture');
  const options=launchOptions(['--center','--legacy','--install-only'], root);
  assert.equal(options.vsix,vsix);
  assert.ok(options.center && options.settings && options.cli && options.legacy && options.installOnly);
  for(const flag of ['settings','cli','history','sessions','preview','codex']) {
    assert.throws(()=>launchOptions(['--center','--'+flag]));
  }
});

test('G+ settings sections reply only to the initiating page and reject expired evidence', async t => {
  const { bridge, vscode, root, env } = activatePreview(t,process.env.CCGUI_PACKAGED,false,installCliF);
  seedSettings(env.HOME,join(root,'P'),true);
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
    if(event==='ecosystem_settings') assert.equal(result.rows[0].name,'G+ prompt');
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
