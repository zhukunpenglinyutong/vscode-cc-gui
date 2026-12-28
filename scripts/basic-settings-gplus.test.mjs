import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadHost } from './test/load-host.mjs';
import { mockVscode } from './test/bridge-fixture.mjs';

function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'basic-gplus-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const project=join(root,'project');
  mkdirSync(project);
  const config=new Map(),state=new Map();
  const vscode={
    workspace:{isTrusted:true,workspaceFolders:[{uri:{scheme:'file',fsPath:project}}],
      getConfiguration:()=>({
        get:key=>config.get(key),
        inspect:key=>({globalValue:config.get(key)}),
        update:async(key,value)=>config.set(key,value),
      })},
    window:{activeColorTheme:{kind:2},showWarningMessage:async(_,__,option)=>option},
    ColorThemeKind:{Dark:2},ConfigurationTarget:{Global:1,Workspace:2,WorkspaceFolder:3},env:{language:'zh-cn'},
  };
  const context={globalState:{get:(key,fallback)=>state.get(key)??fallback,update:async(key,value)=>state.set(key,value)}};
  const {SettingsStore}=loadHost('src/bridge/services/SettingsStore.ts',vscode);
  const {BasicSettingsHandler}=loadHost('src/bridge/handlers/BasicSettingsHandler.ts',vscode);
  const pages=[];
  const handler=new BasicSettingsHandler(context,new SettingsStore(context),()=>{},()=>pages);
  function page(){
    const messages=[];
    const webview={postMessage:m=>{messages.push(m);return true;}};
    pages.push(webview);
    const binding={workspace:project,cwd:project,page:{view:webview},status:'Idle'};
    let seq=0;
    async function send(key='read',value,revision,confirmed=true) {
      const requestId='req-'+ ++seq;
      await handler.handle({event:'basic_settings',webview,confirmed,
        content:JSON.stringify({requestId,key,value,revision})},binding);
      return messages.find(m=>m.type==='basic_settings_result' && m.requestId===requestId);
    }
    return {webview,binding,send,messages};
  }
  return {page,handler,config,state,vscode,root,project,context};
}

test('G7 only confirmed, current reads permit changes; broadcasts do not authorize stale pages',async t=>{
  const {page,state,vscode}=fixture(t);
  const a=page(), b=page();
  const first=await a.send();
  assert.equal(first.values.sendShortcut,'enter');
  assert.equal((await b.send('sendShortcut','cmdEnter',first.revision)).ok,false);
  const second=await b.send();
  assert.equal((await a.send('sendShortcut','cmdEnter',first.revision,false)).ok,false);
  assert.equal(state.size,0);
  const done=await a.send('sendShortcut','cmdEnter',first.revision);
  assert.equal(done.ok,true);
  assert.equal(state.get('ccg.send_shortcut'),'cmdEnter');
  assert.ok(b.messages.some(m=>m.type==='update_send_shortcut'));
  assert.equal((await b.send('sendShortcut','enter',second.revision)).ok,false);
  assert.equal(state.get('ccg.send_shortcut'),'cmdEnter');
  for (const [key,value] of [['sendShortcut','wrong'],['permissionDialogTimeoutSeconds',-1],['language','bad'],
    ['autoOpenFileEnabled','false'],['workingDirectory','/other'],['historyLoadTimeoutSeconds',121]]) {
    assert.equal((await a.send(key,value,done.revision)).ok,false);
  }
  vscode.workspace.isTrusted=false;
  assert.equal((await a.send('language','fr',done.revision)).ok,false);
  assert.equal(state.size,1);
});

test('G7 history, language and notification timeouts share existing stores and fail closed',async t=>{
  const {page,state,context}=fixture(t);
  const p=page();
  let reply=await p.send();
  for (const [key,value] of [['loadHistoryOnStartup',false],['historyLoadTimeoutSeconds',7],
    ['permissionDialogTimeoutSeconds',120],['language','ja'],['streamingEnabled',false],['autoOpenFileEnabled',true]]) {
    reply=await p.send(key,value,reply.revision);
    assert.equal(reply.ok,true,key);
    assert.equal(reply.values[key],value);
  }
  assert.equal(state.get('ccg.history_load_timeout'),7);
  assert.equal(state.get('ccg.user_language'),'ja');
  context.globalState.update=async()=>{throw Error('sensitive');};
  const failed=await p.send('language','en',reply.revision);
  assert.equal(failed.ok,false);
  assert.doesNotMatch(JSON.stringify(failed),/sensitive/);
  assert.equal(state.get('ccg.user_language'),'ja');
});

test('G7 native confirmation is cancelled on release; no workspace executable, fake font or directory redirect',async t=>{
  const {page,vscode,handler,project,root,config,state}=fixture(t);
  const p=page();
  const r=await p.send();
  const cli=join(project,'claude');
  writeFileSync(cli,'never execute',{mode:0o700});
  const font=join(root,'fake.ttf');
  writeFileSync(font,'not a font');
  assert.equal((await p.send('uiFont',font,r.revision)).ok,false);
  assert.equal((await p.send('claudeCliPath',cli,r.revision)).ok,false);
  assert.equal((await p.send('claudeConfigDir',project,r.revision)).ok,false);
  const dir=join(root,'new-config');
  mkdirSync(dir);
  let approve;
  vscode.window.showWarningMessage=(_,__,option)=>new Promise(resolve=>{approve=()=>resolve(option);});
  const late=p.send('claudeConfigDir',dir,r.revision);
  handler.release(p.webview);
  approve();
  await late;
  assert.equal(state.size,0);
  assert.equal(config.size,0);
});

test('G7 saves approved host paths, rejects conflicting writes and sends font data only on apply',async t=>{
  const {page,config,vscode,root}=fixture(t);
  const a=page(), b=page();
  const dir=join(root,'new-config');
  mkdirSync(dir);
  let first=await a.send();
  const second=await b.send();
  let approve;
  vscode.window.showWarningMessage=(_,__,option)=>new Promise(resolve=>{approve=()=>resolve(option);});
  const writing=a.send('claudeConfigDir',dir,first.revision);
  assert.equal((await b.send('sendShortcut','cmdEnter',second.revision)).ok,false);
  config.set('claudeConfigDir','external');
  approve();
  assert.equal((await writing).ok,false);
  assert.equal(config.get('claudeConfigDir'),'external');
  vscode.window.showWarningMessage=async(_,__,option)=>option;
  first=await a.send();
  const changed=await a.send('claudeConfigDir',dir,first.revision);
  assert.equal(changed.ok,true);
  assert.equal(config.get('claudeConfigDir'),dir);
  const font=join(root,'sample.ttf');
  const bytes=Buffer.alloc(32);
  bytes.writeUInt32BE(65536);
  bytes.writeUInt16BE(1,4);
  writeFileSync(font,bytes);
  const saved=await a.send('uiFont',font,changed.revision);
  assert.equal(saved.values.uiFontConfig.customFontPath,font);
  assert.equal(saved.values.uiFontConfig.fontBase64,undefined);
  const applied=b.messages.find(m=>m.name==='applyUiFontConfig');
  assert.equal(JSON.parse(applied.args[0]).fontBase64,bytes.toString('base64'));
  writeFileSync(font,'not a font');
  const next=await b.send();
  assert.equal(next.values.uiFontConfig.effectiveMode,'followEditor');
  assert.equal(next.values.uiFontConfig.warningCode,'fontUnavailable');
});

test('clearing a manual language publishes the VS Code display language to every page', async t => {
  const {page, vscode} = fixture(t);
  const a = page(), b = page();
  const first = await a.send();
  const manual = await a.send('language', 'ja', first.revision);
  vscode.env.language = 'zh-tw';
  const follow = await a.send('language', '', manual.revision);
  assert.equal(follow.ok, true);
  for (const {messages} of [a, b]) {
    const updates = messages.filter(m => m.name === 'applyIdeaLanguageConfig');
    assert.equal(JSON.parse(updates[0].args[0]).language, 'ja');
    assert.deepEqual(JSON.parse(updates[1].args[0]), {
      source:'idea', language:'zh-TW', ideaLocale:'zh-tw', manuallySet:false,
    });
  }
});

test('selection actions follow VS Code folder settings and reject stale or failed writes', async t => {
  const { page, state, vscode, config, project } = fixture(t);
  const a = page(), b = page();
  const key = 'selectionActionsEnabled';
  const setting = 'selectionActions.enabled';
  const original = vscode.workspace.getConfiguration;
  const writes = [];
  vscode.workspace.getConfiguration = (section, resource) => ({
    ...original(),
    update: async (name, value, target) => {
      writes.push([section, resource?.fsPath, name, value, target]);
      config.set(name, value);
    },
  });
  const initial = await a.send();
  assert.equal(initial.values[key], false);
  const other = await b.send();
  assert.equal((await a.send(key, 'true', initial.revision)).ok, false);
  vscode.workspace.isTrusted = false;
  assert.equal((await a.send(key, true, initial.revision)).reason, 'untrusted');
  assert.equal(writes.length, 0);
  vscode.workspace.isTrusted = true;
  const saved = await a.send(key, true, initial.revision);
  assert.equal(saved.values[key], true);
  assert.equal((await b.send(key, false, other.revision)).reason, 'conflict');
  assert.deepEqual(writes, [['ccGui', project, setting, true, vscode.ConfigurationTarget.Workspace]]);
  assert.equal(state.size, 0);
  vscode.workspace.workspaceFile = { scheme: 'file', fsPath: project + '.code-workspace' };
  vscode.workspace.workspaceFolders.push({ uri: { scheme: 'file', fsPath: project + '-other' } });
  const refreshed = await b.send();
  assert.equal(refreshed.values[key], true);
  const disabled = await b.send(key, false, refreshed.revision);
  assert.equal(disabled.values[key], false);
  assert.deepEqual(writes.at(-1), ['ccGui', project, setting, false, vscode.ConfigurationTarget.WorkspaceFolder]);
  vscode.workspace.getConfiguration = () => ({ ...original(), update: async () => { throw Error('write failed'); } });
  assert.equal((await b.send(key, true, disabled.revision)).reason, 'failed');
  assert.equal(config.get(setting), false);
  config.set(setting, 'false');
  const malformed = await a.send();
  assert.equal(malformed.values[key], null);
  assert.equal((await a.send(key, true, malformed.revision)).ok, false);
  assert.equal(config.get(setting), 'false');
  config.set(setting, false);
  vscode.workspace.workspaceFolders.shift();
  const unbound = await a.send();
  assert.equal(unbound.values[key], null);
  assert.equal((await a.send(key, true, unbound.revision)).ok, false);
  assert.equal(config.get(setting), false);
});

test('native selection actions changes refresh the current page after reload', async t => {
  const { vscode, project, context, config } = fixture(t);
  const mock = mockVscode(project);
  let notify;
  Object.assign(mock.workspace, vscode.workspace, {
    onDidChangeConfiguration(listener) { notify = listener; return { dispose() {} }; },
  });
  Object.assign(mock.window, vscode.window);
  const { BridgeServer } = loadHost('src/bridge.ts', { ...vscode, ...mock });
  const bridge = new BridgeServer({ ...context, subscriptions: [], extensionPath: project }, true);
  t.after(() => bridge.dispose());
  const messages = [];
  const raw = { postMessage: message => messages.push(message) };
  bridge.registerWebview(raw);
  const binding = bridge._sessions.get(raw);
  for (const epoch of [1, 2]) {
    bridge._sessions.open(binding, epoch);
    binding.page.decode({ type: 'bridge', payload: 'frontend_ready', epoch });
    const revision = messages.findLast(m => m.type === 'binding_changed').revision;
    await bridge.handleWebviewMessage({ type: 'bridge', epoch, revision, requestId: '1',
      payload: 'basic_settings:' + JSON.stringify({ key: 'read', requestId: 'read' }) }, raw);
    const result = messages.findLast(m => m.type === 'basic_settings_result');
    assert.equal(result.epoch, epoch);
    assert.equal(result.values.selectionActionsEnabled, epoch === 2);
    config.set('selectionActions.enabled', true);
  }
  notify({ affectsConfiguration: key => key === 'ccGui.selectionActions.enabled' });
  notify({ affectsConfiguration: key => key === 'editor.fontSize' });
  assert.deepEqual(messages.filter(m => m.type === 'basic_settings_changed'), [{ type: 'basic_settings_changed', epoch: 2 }]);
});
