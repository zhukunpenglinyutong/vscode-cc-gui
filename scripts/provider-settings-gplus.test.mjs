import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import initSql from '../ai-bridge/node_modules/sql.js/dist/sql-wasm.js';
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
  const store = new ProviderStore({ extensionPath: process.cwd() });
  const handler = new ProviderSettingsHandler({},store);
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
  return { home,config,page,workspace,window,handler,store };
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

test('Codex key replacement requires confirmation and keeps the active key on cancellation', async t=>{
  const { home, config, page, window }=fixture(t);
  const { send, output }=page('codex');
  await send('read');
  const id=(await send('add',{details})).rows.at(-1).id;
  assert.equal((await send('switch',{id})).status,'success');
  const auth=join(home,'.codex/auth.json');
  const update=rotate=>send('update',{id,details,rotate});
  const prompts=[];
  let answer;
  window.showWarningMessage=async (_,__,confirm)=>{ prompts.push('confirm'); return confirm; };
  window.showInputBox=async options=>{ prompts.push(options.password ? 'password' : 'plain'); return answer; };

  assert.equal((await update(false)).status,'success');
  assert.deepEqual(prompts,['confirm']);
  assert.ok(JSON.parse(read(auth)).OPENAI_API_KEY===secret);
  const sharedBefore=read(config), authBefore=read(auth);
  assert.equal((await update(true)).status,'cancelled');
  assert.ok(read(config)===sharedBefore && read(auth)===authBefore);

  answer='replacement-test-key';
  assert.equal((await update(true)).status,'success');
  assert.deepEqual(prompts,['confirm','confirm','password','confirm','password']);
  assert.ok(JSON.parse(read(auth)).OPENAI_API_KEY===answer);
  assert.ok(read(config).includes(answer) && !read(config).includes(secret));
  assert.ok(!JSON.stringify(output).includes(secret) && !JSON.stringify(output).includes(answer));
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

const relay = 'model_provider="custom"\nmodel="offline"\n[model_providers.custom]\nname="Demo"\n' +
  'base_url="https://example.invalid/v1"\nwire_api="responses"\nrequires_openai_auth=true\n';
const apiAuth = { auth_mode:'apikey', OPENAI_API_KEY:secret };

async function ccSwitchDatabase(config) {
  const sql=await initSql();
  const db=new sql.Database();
  db.run('CREATE TABLE providers(id TEXT, name TEXT, app_type TEXT, settings_config TEXT, notes TEXT)');
  db.run('INSERT INTO providers VALUES (?,?,?,?,?)',
    ['a','Example','codex',JSON.stringify({config,auth:apiAuth}),'Imported']);
  const bytes=Buffer.from(db.export());
  db.close();
  return bytes;
}

test('Codex can edit and activate an explicit API key imported from cc-switch without exposing it', async t=>{
  const { page, store, config, home, window, workspace }=fixture(t);
  const preview=await store.previewDatabase(await ccSwitchDatabase(relay));
  assert.equal(preview.commit([0]),1);
  const {send,output}=page('codex');
  const row=(await send('read')).rows.at(-1);
  assert.deepEqual(row.details,{...details,remark:'Imported'});
  window.showInputBox=async()=>assert.fail('should reuse the key at the same endpoint');
  assert.equal((await send('update',{id:row.id,details})).status,'success');
  assert.equal((await send('switch',{id:row.id})).status,'success');
  assert.equal(JSON.parse(read(config)).codex.current,row.id);
  assert.deepEqual(JSON.parse(read(join(home,'.codex/auth.json'))),apiAuth);
  assert.match(read(join(home,'.codex/config.toml')),/example\.invalid/);
  const { supplierForTurn }=loadHost('src/bridge/services/SessionSuppliers.ts',{workspace});
  assert.equal(supplierForTurn({provider:'codex'}).supplierId,row.id);
  assert.ok(!JSON.stringify(output).includes(secret));
});

test('cc-switch full profiles omit tools before duplicate checks and keep the selected route',async t=>{
  const { page, store, config, home }=fixture(t);
  const tools='notify=["test-only-command"]\n"hooks".enabled=true\n';
  const tables='[mcp_servers.test]\ncommand="test-only-command"\n[[skills.config]]\npath="test-only-path"\n';
  const extra='[preferences]\nlabel="[mcp_servers.test]"\n';
  const input=await ccSwitchDatabase(tools+relay+tables+extra);
  const source=Buffer.from(input);
  const preview=await store.previewDatabase(input);
  assert.equal(preview.commit([0]),1);
  assert.ok(input.equals(source));
  const {send}=page('codex');
  const row=(await send('read')).rows.at(-1);
  assert.equal(row.canSwitch,true);
  const saved=JSON.parse(read(config)).codex.providers[row.id].configToml;
  assert.ok(saved.includes(relay) && saved.includes(extra));
  assert.doesNotMatch(saved,/test-only-command|test-only-path|hooks|skills/);
  assert.equal((await store.previewDatabase(await ccSwitchDatabase(relay+extra))).rows[0].status,'duplicate');
  const native=join(home,'.codex/config.toml');
  const local='[mcp_servers.local]\ncommand="keep"\n';
  writeFileSync(native,local);
  await send('read');
  assert.equal((await send('switch',{id:row.id})).status,'success');
  assert.ok(read(native).includes(local));
  assert.doesNotMatch(read(native),/test-only-command|test-only-path|hooks|skills/);
});

test('native Codex routing or login conflicts leave both files and the selection unchanged',async t=>{
  const { page, store, config, home }=fixture(t);
  (await store.previewDatabase(await ccSwitchDatabase(relay))).commit([0]);
  const {send,output}=page('codex');
  const before=read(config);
  const auth=join(home,'.codex/auth.json'), toml=join(home,'.codex/config.toml');
  const login=JSON.stringify({auth_mode:'chatgpt',tokens:{access_token:secret}});
  for (const [localAuth,localToml] of [[login,'# local'],['{}',relay]]) {
    writeFileSync(auth,localAuth);
    writeFileSync(toml,localToml);
    const snapshot=await send('read');
    const row=snapshot.rows.at(-1);
    const conflict=await send('switch',{id:row.id});
    assert.equal(conflict.status,'codexConflict');
    assert.equal(conflict.revision,snapshot.revision);
    assert.equal(read(auth),localAuth);
    assert.equal(read(toml),localToml);
    assert.equal(read(config),before);
    assert.equal((await send('switch',{id:row.id})).status,'codexConflict');
    writeFileSync(toml,localToml+'\n');
    assert.equal((await send('switch',{id:row.id,revision:snapshot.revision})).status,'changed');
    assert.equal(read(toml),localToml+'\n');
    assert.equal(read(config),before);
  }
  assert.ok(!JSON.stringify(output).includes(secret));
});

test('an imported multiline remark does not block a valid Codex switch or change the saved note',async t=>{
  const { page, store, config }=fixture(t);
  const remark='line one\nline two';
  store.previewBackup('codex',[{name:'Relay',configToml:relay,authJson:JSON.stringify({OPENAI_API_KEY:secret}),remark}]).commit([0]);
  const {send}=page('codex');
  const row=(await send('read')).rows.at(-1);
  assert.equal(row.canSwitch,true);
  assert.equal((await send('switch',{id:row.id})).status,'success');
  assert.equal(JSON.parse(read(config)).codex.providers[row.id].remark,remark);
});

for (const engine of ['claude','codex']) {
  test(engine+' can complete, activate and remove a long imported profile without truncating saved metadata',async t=>{
    const { page, store, config, window }=fixture(t);
    const name='Long\n'+ 'provider'.repeat(24);
    const remark='Imported\n'+ 'note'.repeat(150);
    const entry=engine==='codex' ? {configToml:relay,authJson:'{}'} : {settingsConfig:{env:{}}};
    store.previewBackup(engine,[{name,remark,...entry}]).commit([0]);
    const {send,output}=page(engine);
    const row=(await send('read')).rows.at(-1);
    assert.equal(row.canSwitch,false);
    assert.ok(row.details && row.details.name.length<=128 && !row.details.name.includes('\n'));
    assert.equal(row.details.remark,null);
    const id=row.id;
    const before=read(config);
    window.showInputBox=async()=>undefined;
    assert.equal((await send('update',{id,details:row.details})).status,'cancelled');
    assert.equal(read(config),before);
    window.showInputBox=async()=>secret;
    await send('read');
    assert.equal((await send('update',{id,details:row.details})).status,'success');
    const saved=JSON.parse(read(config))[engine].providers[id];
    assert.equal(saved.name,name);
    assert.equal(saved.remark,remark);
    assert.equal((await send('switch',{id})).status,'success');
    assert.equal((await send('delete',{id})).status,'active');
    await send('read');
    const native=engine==='codex' ? '__codex_cli_login__' : '__cli_login__';
    assert.equal((await send('switch',{id:native})).status,'success');
    assert.equal((await send('delete',{id})).status,'success');
    assert.equal(JSON.parse(read(config))[engine].providers[id],undefined);
    assert.ok(!JSON.stringify(output).includes(secret));
  });
}

test('an active Codex import with empty auth can accept a key without claiming another local key',async t=>{
  const { page, config, home }=fixture(t);
  const state=JSON.parse(read(config));
  state.codex={current:'relay',providers:{relay:{name:'Relay',configToml:relay,authJson:'{}'}}};
  const before=JSON.stringify(state);
  writeFileSync(config,before);
  const auth=join(home,'.codex/auth.json');
  const toml=join(home,'.codex/config.toml');
  const local='{"OPENAI_API_KEY":"other-local-key"}';
  writeFileSync(auth,local);
  const {send,output}=page('codex');
  const row=(await send('read')).rows.at(-1);
  assert.ok(row.active && row.details && !row.canSwitch);
  const edit={id:row.id,details:row.details};
  assert.equal((await send('update',edit)).status,'codexConflict');
  assert.equal(read(config),before);
  assert.equal(read(auth),local);
  assert.ok(!existsSync(toml));
  writeFileSync(auth,'{}');
  await send('read');
  const saved=await send('update',edit);
  assert.equal(saved.status,'success');
  assert.equal(saved.rows.at(-1).canSwitch,true);
  assert.deepEqual(JSON.parse(read(auth)),{OPENAI_API_KEY:secret});
  assert.match(read(toml),/example\.invalid/);
  assert.doesNotMatch(JSON.stringify(output),/test-only-key|other-local-key/);
});

test('Codex catches unusable routes before asking to activate or changing credentials',async t=>{
  const { page, config, home, window }=fixture(t);
  const bad=[undefined, '  ', 'model_provider="missing"', relay.replaceAll('custom','openai'),
    relay.replace('model_provider="custom"\n',''),
    relay.replace('requires_openai_auth=true','requires_openai_auth="true"')];
  const state=JSON.parse(read(config));
  state.codex.providers=Object.fromEntries(bad.map((configToml,i)=>[i,{name:'Bad '+i,configToml,authJson:JSON.stringify(apiAuth)}]));
  const before=JSON.stringify(state);
  writeFileSync(config,before);
  let prompts=0;
  window.showWarningMessage=async()=>{prompts++;};
  const {send}=page('codex');
  for (const i of bad.keys()) {
    const id=String(i);
    const row=(await send('read')).rows.find(r=>r.id===id);
    assert.equal(row.canSwitch,false);
    assert.equal(row.issue,'invalidRoute');
    assert.notEqual((await send('switch',{id})).status,'success');
  }
  assert.equal(prompts,0);
  assert.equal(read(config),before);
  assert.ok(!existsSync(join(home,'.codex/auth.json')));
});

test('Claude converts numeric timeout and limit options for the CLI only and detaches unchanged options',async t=>{
  const { page, config, home, store }=fixture(t);
  const env={ANTHROPIC_API_KEY:secret,API_TIMEOUT_MS:60000,CLAUDE_CODE_MAX_OUTPUT_TOKENS:8000,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC:true};
  store.previewBackup('claude',[{name:'Relay',settingsConfig:{env}}]).commit([0]);
  const {send}=page('claude');
  const row=(await send('read')).rows.at(-1);
  assert.equal(row.canSwitch,true);
  assert.equal((await send('switch',{id:row.id})).status,'success');
  const native=join(home,'custom/settings.json');
  const saved=JSON.parse(read(native));
  assert.equal(saved.env.API_TIMEOUT_MS,'60000');
  assert.equal(saved.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS,'8000');
  assert.equal(saved.env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC,'1');
  assert.deepEqual(JSON.parse(read(config)).claude.providers[row.id].settingsConfig.env,env);
  saved.env.API_TIMEOUT_MS='90000';
  writeFileSync(native,JSON.stringify(saved));
  assert.equal((await send('switch',{id:'__cli_login__'})).status,'changed');
  assert.deepEqual(JSON.parse(read(native)),saved);
  await send('read');
  assert.equal((await send('switch',{id:'__cli_login__'})).status,'success');
  assert.deepEqual(JSON.parse(read(native)).env,{API_TIMEOUT_MS:'90000'});
});

test('Claude launch overrides cannot be activated when the chat would refuse them',async t=>{
  const { page, store, config, home }=fixture(t);
  const env={ANTHROPIC_API_KEY:secret, PATH:'test-only-path'};
  store.previewBackup('claude',[{name:'Imported',settingsConfig:{env}}]).commit([0]);
  const before=read(config);
  const {send,output}=page('claude');
  const row=(await send('read')).rows.at(-1);
  assert.equal(row.issue,'launchSettings');
  assert.equal(row.canSwitch,false);
  assert.notEqual((await send('switch',{id:row.id})).status,'success');
  assert.equal(read(config),before);
  assert.ok(!existsSync(join(home,'custom/settings.json')));
  assert.doesNotMatch(JSON.stringify(output),/test-only-key|test-only-path/);
});

test('Codex explains blocked rows and rechecks forged switches without changing local files',async t=>{
  const { page, home, config }=fixture(t);
  const stored=JSON.parse(read(config));
  const cases=[
    ['externalAuth',relay,{...apiAuth,auth_mode:'chatgpt'}],
    ['externalAuth',relay,{...apiAuth,tokens:{access_token:secret}}],
    ['externalAuth',relay+'env_key="OTHER_KEY"\n',apiAuth],
    ['externalAuth',relay+'http_headers={Authorization="test-only-key"}\n',apiAuth],
    ['extraSettings',relay+'[mcp_servers.demo]\ncommand="ignored"\n',apiAuth],
    ['invalidEndpoint',relay.replace('https:', 'http:'),apiAuth],
    ['invalidProfile','model = [',apiAuth],
  ];
  stored.codex.providers=Object.fromEntries(cases.map(([,configToml,auth],i)=>[i,{
    name:'Case '+i, configToml, authJson:JSON.stringify(auth),
  }]));
  const before=JSON.stringify(stored);
  writeFileSync(config,before);
  const {send,output}=page('codex');
  for (const [i,[issue]] of cases.entries()) {
    const id=String(i);
    const row=(await send('read')).rows.find(item=>item.id===id);
    assert.equal(row.issue,issue);
    assert.equal(row.details,undefined);
    assert.notEqual((await send('switch',{id,canSwitch:true})).status,'success');
    assert.equal(read(config),before);
    assert.equal(existsSync(join(home,'.codex/auth.json')),false);
    assert.equal(existsSync(join(home,'.codex/config.toml')),false);
  }
  assert.ok(!JSON.stringify(output).includes(secret));
});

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
    assert.equal(switched.status,'claudeConflict');
    assert.equal(switched.revision,added.revision);
    assert.equal(read(native),original);
    assert.equal(read(config),before);
    assert.equal((await send('sort',{ids:[added.rows.at(-1).id]})).status,'success');
    assert.equal(read(native),original);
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
