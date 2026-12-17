import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { loadHost } from './test/load-host.mjs';

const secret = 'test-only-key';
const read = file => readFileSync(file, 'utf8');
const details = { name: 'Example', model: 'offline', endpoint: 'https://example.invalid/v1', remark: '', auth: 'key' };

function fixture(t) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'providers-gplus-')));
  const old = { ...process.env };
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: join(home,'.codex'), CLAUDE_CONFIG_DIR: join(home,'.claude') });
  t.after(() => { Object.assign(process.env,old); rmSync(home,{ recursive:true, force:true }); });
  assert.equal(homedir(), home);
  for (const dir of ['.codemoss', '.claude', '.codex', 'custom']) mkdirSync(join(home,dir));
  const config = join(home,'.codemoss/config.json');
  writeFileSync(config,JSON.stringify({ version: 2, unknown: true, codex: { current:'__codex_cli_login__', localConfigAuthorized:true } }));
  const workspace = { isTrusted:true, textDocuments:[], getConfiguration:()=>({inspect:()=>({globalValue:join(home,'custom')})}) };
  const window = { showWarningMessage: async (_, __, ok)=>ok, showInputBox:async()=>secret };
  const { ProviderSettingsHandler } = loadHost('src/bridge/handlers/ProviderSettingsHandler.ts', { workspace,window,env:{language:'en'} });
  const { ProviderStore } = loadHost('src/bridge/services/ProviderStore.ts');
  const handler = new ProviderSettingsHandler({},new ProviderStore({}));
  let seq=0;
  function page(engine) {
    const output=[];
    const view={postMessage:m=>{ output.push(m); return true; }};
    const binding={page:{view}};
    const send=async (action, fields={})=>{
      const requestId = 'provider-'+(++seq);
      const revision=output.at(-1)?.revision;
      await handler.handle({webview:view,event:'provider_settings',content:JSON.stringify({action,requestId,engine,revision,...fields})},binding);
      return output.find(m=>m.requestId===requestId);
    };
    return { send, output, view, binding };
  }
  return { home,config,page,workspace,window,handler };
}

for (const engine of ['claude','codex']) {
  test(engine+' settings add, activate, sort, update and delete respect native ownership and hide credentials',async t=>{
    const { home, config, page } = fixture(t);
    const {send,output}=page(engine);
    const native=join(home,engine==='claude'?'custom/settings.json':'.codex/config.toml');
    const foreign=engine==='claude'?'{"other":true,"env":{"KEEP":"yes"}}':'# other\n[features]\nkeep = true\n';
    writeFileSync(native,foreign);
    assert.equal((await send('read')).status,'success');
    const first=await send('add',{details});
    assert.equal(first.status,'success');
    const id=first.rows.at(-1).id;
    assert.equal(read(native),foreign);
    assert.equal((await send('switch',{id})).status,'success');
    assert.equal(JSON.parse(read(config))[engine].current,id);
    assert.match(read(native),/example\.invalid/);
    assert.match(read(native),/other/);
    assert.equal(existsSync(join(home,'.claude/settings.json')),false);
    const second=await send('add',{details:{...details,name:'Second'}});
    const next=second.rows.at(-1).id;
    const sorted=await send('sort',{ids:[next,id]});
    assert.equal(sorted.rows.at(-1).id,id);
    assert.equal((await send('update',{id,details:{...details,model:'edited'}})).status,'success');
    assert.match(read(native),/edited/);
    assert.equal((await send('delete',{id:next})).status,'success');
    const shared=JSON.parse(read(config));
    assert.equal(shared.unknown,true);
    assert.equal(shared[engine].providers[next],undefined);
    assert.equal(shared[engine].current,id);
    assert.ok(read(config).includes(secret));
    assert.ok(!JSON.stringify(output).includes(secret));
  });
}

test('cross-page and stale selections, changed native files and dirty documents cannot authorize writes', async t=>{
  const { home, config, page, window, workspace }=fixture(t);
  const a=page('claude'), b=page('claude');
  const first=await a.send('read');
  const before=read(config);
  assert.notEqual((await b.send('add',{details,revision:first.revision})).status,'success');
  await a.send('read');
  window.showInputBox=async()=>{ writeFileSync(config,before+' ');return secret; };
  assert.notEqual((await a.send('add',{details})).status,'success');
  assert.equal(read(config),before+' ');
  window.showInputBox=async()=>secret;
  await a.send('read');
  const id=(await a.send('add',{details})).rows.at(-1).id;
  const snapshot=read(config);
  const native=join(home,'custom/settings.json');
  window.showWarningMessage=async(_,__,ok)=>{ writeFileSync(native,'{"external":true}'); return ok; };
  assert.notEqual((await a.send('switch',{id})).status,'success');
  assert.equal(read(native),'{"external":true}');
  workspace.textDocuments=[{uri:{scheme:'file',fsPath:config},isDirty:true}];
  await a.send('read');
  assert.notEqual((await a.send('delete',{id})).status,'success');
  assert.equal(read(config),snapshot);
});

test('cancel, unmount, trust loss and unsafe endpoints preserve both shared and native configuration',async t=>{
  const { page, config, window, workspace, handler }=fixture(t);
  const a=page('codex');
  const before=read(config);
  await a.send('read');
  assert.notEqual((await a.send('add',{details:{...details,endpoint:'https://user:pass@example.invalid/'}})).status,'success');
  await a.send('read');
  window.showInputBox=async()=>undefined;
  assert.notEqual((await a.send('add',{details})).status,'success');
  await a.send('read');
  window.showInputBox=async()=>{handler.release(a.view);return secret;};
  assert.notEqual((await a.send('add',{details}))?.status,'success');
  await a.send('read');
  workspace.isTrusted=false;
  assert.notEqual((await a.send('add',{details})).status,'success');
  assert.equal(read(config),before);
});

test('changing the endpoint must obtain fresh credentials and stale approvals cannot replay',async t=>{
  const { page,config,window }=fixture(t);
  const p=page('claude');
  await p.send('read');
  const {rows,revision}=await p.send('add',{details});
  const id=rows.at(-1).id;
  const before=read(config);
  window.showInputBox=async()=>undefined;
  const changed={...details,endpoint:'https://other.invalid/'};
  assert.notEqual((await p.send('update',{id,details:changed})).status,'success');
  assert.equal(read(config),before);
  await p.send('read');
  window.showInputBox=async()=>'new-key';
  assert.equal((await p.send('update',{id,details:changed})).status,'success');
  assert.ok(!read(config).includes(secret));
  assert.notEqual((await p.send('delete',{id,revision})).status,'success');
  assert.ok(read(config).includes('new-key'));
});

for (const [engine,id] of [['claude','__cli_login__'],['codex','__codex_cli_login__']]) {
  test(engine+' CLI authorization and explicit revocation do not silently restore a default supplier',async t=>{
    const { page, config, workspace }=fixture(t);
    const p=page(engine);
    await p.send('read');
    assert.equal((await p.send('switch',{id})).status,'success');
    const granted=JSON.parse(read(config))[engine];
    assert.equal(granted.current,id);
    if(engine==='codex') assert.equal(granted.localConfigAuthorized,true);
    assert.equal((await p.send('revoke',{id})).status,'success');
    const revoked=JSON.parse(read(config))[engine];
    if(engine==='codex') assert.equal(revoked.localConfigAuthorized,false);
    const { supplierForTurn }=loadHost('src/bridge/services/SessionSuppliers.ts',{workspace});
    assert.throws(()=>supplierForTurn({provider:engine}),/supplier_unavailable/);
    assert.equal((await p.send('switch',{id})).status,'success');
  });
}

test('Codex route edits preserve unmanaged TOML and refuse to show advanced authentication data',async t=>{
  const { page, config }=fixture(t);
  const stored = JSON.parse(read(config));
  const configToml = '# keep comment\nmodel_provider = "sample"\nmodel = "old" # unchanged\n[model_providers.sample]\nname = "local"\nbase_url = "https://example.invalid/v1"\n';
  const authJson = JSON.stringify({ OPENAI_API_KEY:secret });
  stored.codex.providers = { a:{name:'A',configToml,authJson}, b:{name:'B',authJson,configToml:configToml+'experimental_bearer_token="private"\n'} };
  writeFileSync(config,JSON.stringify(stored));
  const {send,output}=page('codex');
  const snapshot=await send('read');
  assert.equal(snapshot.rows.at(-1).details,undefined);
  assert.equal((await send('update',{id:'a',details})).status,'success');
  const next = JSON.parse(read(config)).codex.providers;
  assert.equal(next.a.configToml,configToml.replace('"old"','"offline"'));
  assert.deepEqual(next.b,stored.codex.providers.b);
  assert.equal(JSON.stringify(output).includes('private'),false);
  assert.equal(JSON.stringify(output).includes(secret),false);
});

for (const extra of [{env:{ANTHROPIC_CUSTOM_HEADERS:'x-api-key: synthetic-old'}},
  {env:{CLAUDE_CODE_OAUTH_TOKEN:'synthetic-old'}},{apiKeyHelper:'synthetic-old'}]) {
  const key=Object.keys(extra.env ?? extra)[0];
  test('a new Claude endpoint never inherits local '+key,async t=>{
    const {home,config,page}=fixture(t);
    const native=join(home,'custom/settings.json');
    const original=JSON.stringify(extra);
    writeFileSync(native,original);
    const {send,output}=page('claude');
    await send('read');
    const added=await send('add',{details});
    const before=read(config);
    const switched=await send('switch',{id:added.rows.at(-1).id});
    assert.notEqual(switched.status,'success');
    assert.equal(read(native),original);
    assert.equal(read(config),before);
    assert.doesNotMatch(JSON.stringify(output),/synthetic-old/);
  });
}

test('advanced Claude OAuth routes cannot be re-pointed with a retained credential',async t=>{
  const {config,page}=fixture(t);
  const original=JSON.parse(read(config));
  const env={ANTHROPIC_API_KEY:secret,ANTHROPIC_BASE_URL:'https://old.invalid',claude_code_oauth_token:'synthetic-old'};
  original.claude={current:'__cli_login__',providers:{old:{id:'old',name:'Old',settingsConfig:{env}}}};
  writeFileSync(config,JSON.stringify(original));
  const before=read(config);
  const {send,output}=page('claude');
  const catalog=await send('read');
  assert.equal(catalog.rows.find(row=>row.id==='old').details,undefined);
  assert.notEqual((await send('update',{id:'old',details})).status,'success');
  assert.equal(read(config),before);
  assert.doesNotMatch(JSON.stringify(output),/synthetic-old|test-only-key/);
});
