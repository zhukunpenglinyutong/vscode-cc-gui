import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadHost } from './test/load-host.mjs';

function setup(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'settings-')));
  const project=join(root,'P'), dir=join(root,'claude'), file=join(dir,'settings.json');
  for (const d of [dir,project]) mkdirSync(d);
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const state = new Map();
  const globalState = { get:(k,def)=>state.get(k)??def, update:async(k,v)=>state.set(k,v) };
  const workspace = {isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:project}}],textDocuments:[],
    getConfiguration:()=>({inspect:k=>k==='claudeConfigDir'?{globalValue:dir}:{}})};
  const window={showWarningMessage:async(_,__,yes)=>yes};
  const vscode={workspace,window,env:{language:'zh-cn'}};
  const {SettingsStore}=loadHost('src/bridge/services/SettingsStore.ts',vscode);
  const {AdvancedSettingsHandler}=loadHost('src/bridge/handlers/AdvancedSettingsHandler.ts',vscode);
  const host=new AdvancedSettingsHandler({globalState},new SettingsStore({globalState}));
  function page(provider='claude') {
    const out=[];
    const webview={postMessage:m=>out.push(m)};
    const binding={provider,page:{view:webview},workspace:project,cwd:project};
    let id=0;
    return async function send(tab,key='read',value,revision) {
      const requestId='a'+ ++id;
      const content=JSON.stringify({requestId,tab,key,value,revision});
      await host.handle({event:'advanced_settings',webview,confirmed:true,content},binding);
      return out.find(m=>m.requestId===requestId && m.type==='advanced_settings_result');
    };
  }
  return {state,project,file,workspace,window,page,send:page(),globalState};
}

test('Claude auxiliary models default to Sonnet 5.5 and migrate only retired IDs on read', async t => {
  const {state,send}=setup(t);
  for (const [tab,key] of [['commit','ccg.commit_ai_config'],['promptEnhancer','ccg.prompt_enhancer_config']]) {
    assert.equal((await send(tab)).values.models.claude,'claude-sonnet-5-5');
    assert.equal(state.has(key),false);
    for (const [saved,expected] of [
      ['claude-sonnet-4-6','claude-sonnet-5-5'], ['claude-sonnet-4-7','claude-sonnet-5-5'],
      ['claude-opus-4-8','claude-opus-5-5'], ['claude-opus-4-6','claude-opus-4-6'],
      ['claude-sonnet-5-6','claude-sonnet-5-6'], ['vendor/claude-opus-5','vendor/claude-opus-5'],
    ]) {
      const entry={models:{claude:saved,codex:'other'}};
      state.set(key,structuredClone(entry));
      assert.deepEqual((await send(tab)).values.models,{claude:expected,codex:'other'});
      assert.deepEqual(state.get(key),entry);
    }
  }
});

test('G10 bound prompt writes preserve foreign models and project entries and reject stale revisions',async t=>{
  const {send,state,project,page,globalState}=setup(t);
  const config='ccg.commit_ai_config', map='ccg.project_commit_prompt';
  state.set(config,{future:true,models:{other:'opaque'}});
  state.set(map,{other:'untouched'});
  const a=await send('commit');
  assert.ok(a.ok);
  assert.equal((await page()('commit','provider','claude',a.revision)).ok,false);
  const b=await send('commit','provider','claude',a.revision);
  assert.equal(b.values.provider,'claude');
  const c=await send('commit','model','claude-demo',b.revision);
  assert.equal(c.values.models.claude,'claude-demo');
  assert.deepEqual(state.get(config),{future:true,provider:'claude',models:{other:'opaque',claude:'claude-demo'}});
  assert.equal((await send('commit','project','bad',a.revision)).reason,'conflict');
  const d=await send('commit','project','P only',c.revision);
  assert.ok(d.ok);
  assert.deepEqual(state.get(map),{other:'untouched',[project]:'P only'});
  globalState.update=async()=>{throw Error('private')};
  assert.equal((await send('commit','project','lost',d.revision)).ok,false);
  assert.equal(state.get(map)[project],'P only');
  state.set(map,'damaged');
  assert.equal((await send('commit')).ok,false);
  assert.equal(state.get(map),'damaged');
});

test('G10 enhancer is independent and rejects untrusted or malformed model edits',async t=>{
  const {state,send,workspace}=setup(t);
  const a=await send('promptEnhancer');
  assert.equal(a.values.effectiveProvider,'claude');
  assert.equal((await send('promptEnhancer','model','--unsafe',a.revision)).ok,false);
  const b=await send('promptEnhancer','provider','codex',(await send('promptEnhancer')).revision);
  assert.equal(b.values.provider,'codex');
  assert.equal(state.has('ccg.commit_ai_config'),false);
  workspace.isTrusted=false;
  assert.equal((await send('promptEnhancer','provider',null,b.revision)).ok,false);
  assert.equal(state.get('ccg.prompt_enhancer_config').provider,'codex');
});

test('G10 Claude edits only allow/ask/deny after confirmation, rejects changed/dirty/symlink files',async t=>{
  const {file,send,page,window,workspace}=setup(t);
  const initial='{"env":{"secret":"hidden"},"permissions":{"extra":7,"ask":["Edit"]}}';
  writeFileSync(file,initial,{mode:0o600});
  const read=()=>send('permissions');
  const save=async()=>send('permissions','deny',['Bash(cat:*)'],(await read()).revision);
  assert.doesNotMatch(JSON.stringify(await read()),/secret|hidden|extra/);
  assert.equal((await page('codex')('permissions')).ok,false);
  assert.equal((await save()).ok,true);
  assert.deepEqual(JSON.parse(readFileSync(file,'utf8')).permissions,{extra:7,ask:['Edit'],deny:['Bash(cat:*)']});
  writeFileSync(file,initial);
  window.showWarningMessage=async()=>undefined;
  assert.equal((await save()).reason,'cancelled');
  assert.equal(readFileSync(file,'utf8'),initial);
  window.showWarningMessage=async(_,__,ok)=>{writeFileSync(file,'{}');return ok;};
  assert.equal((await save()).ok,false);
  assert.equal(readFileSync(file,'utf8'),'{}');
  workspace.textDocuments=[{isDirty:true,uri:{scheme:'file',fsPath:file}}];
  window.showWarningMessage=async(_,__,ok)=>ok;
  assert.equal((await save()).ok,false);
  assert.equal(readFileSync(file,'utf8'),'{}');
  workspace.textDocuments=[];
  writeFileSync(file,'{"permissions":{},"permissions":{}}');
  assert.equal((await read()).ok,false);
  rmSync(file);
  writeFileSync(file+'.external',initial);
  symlinkSync(file+'.external',file);
  assert.equal((await read()).ok,false);
  assert.equal(readFileSync(file+'.external','utf8'),initial);
});

test('G10 checks the final permission document size and disregards unrelated unsaved new files',async t=>{
  const {file,send,workspace}=setup(t);
  const original=JSON.stringify({keep:'x'.repeat(2*1024*1024-15)});
  writeFileSync(file,original);
  const edit=async()=>send('permissions','ask',['Edit'],(await send('permissions')).revision);
  assert.equal((await edit()).ok,false);
  assert.ok(readFileSync(file,'utf8')===original);
  writeFileSync(file,'{}');
  workspace.textDocuments=[{isDirty:true,uri:{scheme:'file',fsPath:file+'.new'}}];
  assert.ok((await edit()).ok);
});
