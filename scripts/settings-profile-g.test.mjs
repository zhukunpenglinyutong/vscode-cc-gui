import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { launchOptions } from './test/launch-options.mjs';
import { seedSettings } from './test/settings-profile.mjs';
import { installCliF } from './test/cli-f.mjs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

test('G has a distinct VSIX and includes E/F offline simulators',()=>{
  for(const other of ['--cli','--history','--sessions','--preview','--codex']) {
    assert.throws(()=>launchOptions(['--settings',other]));
  }
  const options=launchOptions(['--settings','--legacy','--install-only']);
  assert.equal(options.vsix,resolve('ccgui-phase-g-preview.vsix'));
  assert.ok(options.history && options.preview && options.cli && options.legacy && options.installOnly);
});

test('installed host routes Hooks, two import previews and real six-source child only to originating page',async t=>{
  const {bridge,vscode,root,env}=activatePreview(t,process.env.CCGUI_PACKAGED,false,installCliF);
  bridge.context.globalStorageUri={fsPath:join(root,'storage')};
  const workspace=join(root,'P');
  seedSettings(env.HOME,workspace);
  const config=join(env.HOME,'.codemoss/config.json');
  const before=readFileSync(config,'utf8');
  vscode.workspace.isTrusted=true;
  vscode.Uri.file=fsPath=>({scheme:'file',fsPath});
  const a=openPage(bridge),b=openPage(bridge);
  await a.reload();
  await b.reload();
  assert.ok(await a.send('get_hooks',{requestId:'catalog'}));
  const result=a.messages.findLast(m=>m.name==='onHookResult').args[0];
  assert.equal(result.items.filter(r=>r.command==='offline-first').length,2);
  for(const engine of ['claude','codex']) {
    const name=engine==='claude'?'ccgui-claude.json':'cc-switch.db';
    vscode.window.showOpenDialog=async()=>[vscode.Uri.file(join(workspace,name))];
    const event=engine==='claude'?'provider_backup':'open_file_chooser_for_codex_cc_switch';
    assert.ok(await a.send(event,{requestId:engine,engine,action:'select'}));
    const data=a.messages.findLast(m=>m.type==='provider_backup_result');
    assert.equal(data.fileName,name);
    assert.equal(data.rows[0].status,'new');
    assert.doesNotMatch(JSON.stringify(data),/synthetic|demo-only|127\.0\.0\.1/);
    assert.equal(readFileSync(config,'utf8'),before);
  }
  assert.ok(await a.send('usage_sync',{id:'usage'}));
  await waitFor('local scan',()=>a.messages.some(m=>m.name==='onUsageStatistics' && ['done','error','failed'].includes(m.args[1].phase)));
  const updates=a.messages.filter(m=>m.name==='onUsageStatistics').map(m=>m.args[1]);
  assert.equal(updates.at(-1).phase,'done',JSON.stringify(updates.at(-1)));
  const resultCounts={};
  for(const row of updates.flatMap(m=>m.batch || [])) resultCounts[row[0]]=(resultCounts[row[0]]||0)+row[4]+row[5]+row[6]+row[7];
  assert.deepEqual(resultCounts,{Claude:155,Codex:60,DSH:24,OpenCode:15,Antigravity:30,Gemini:14});
  assert.ok(!b.messages.some(m=>m.name==='onUsageStatistics' || m.name==='onHookResult' || m.type==='provider_backup_result'));
});

test('an invalid explicit Claude directory never falls back to HOME or blocks the other five sources', async t => {
  const {bridge, vscode, root, env} = activatePreview(t, process.env.CCGUI_PACKAGED, false, installCliF);
  bridge.context.globalStorageUri = {fsPath:join(root,'storage')};
  seedSettings(env.HOME, join(root,'P'));
  vscode.workspace.isTrusted = true;
  const page = openPage(bridge);
  await page.reload();
  const previous = process.env.CLAUDE_CONFIG_DIR;
  process.env.CLAUDE_CONFIG_DIR = join(root, 'missing-profile');
  t.after(() => {
    if (previous === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previous;
  });
  await page.send('usage_sync',{id:'missing'});
  const updates = () => page.messages.filter(m=>m.name==='onUsageStatistics').map(m=>m.args[1]);
  await waitFor('partial scan', () => ['done','error','failed'].includes(updates().at(-1)?.phase));
  const result = updates().at(-1);
  assert.equal(result.phase, 'error');
  assert.equal(result.sources.Claude.failed, 1);
  const sources = new Set(updates().flatMap(m=>m.batch || []).map(row=>row[0]));
  assert.deepEqual(sources, new Set(['Codex','Gemini','Antigravity','DSH','OpenCode']));
});
