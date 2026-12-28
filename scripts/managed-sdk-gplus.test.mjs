import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { loadHost } from './test/load-host.mjs';

const pkg = '@anthropic-ai/claude-agent-sdk';
const high = '0.3.311', low = '0.3.182';
function fixture(t, overrides = {}, registry = () => { throw new Error('Unexpected SDK version query'); }, detect = false) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'g8-sdk-')));
  const old = { ...process.env };
  Object.assign(process.env, { HOME:root, USERPROFILE:root, CODEX_HOME:join(root,'.codex'),
    CLAUDE_CONFIG_DIR:join(root,'.claude'), ANTHROPIC_API_KEY:'secret-test-key', npm_config_foo:'private' });
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in old)) delete process.env[key];
    Object.assign(process.env, old);
    fs.rmSync(root,{recursive:true, force:true});
  });
  assert.equal(homedir(),root);
  const base = join(root,'.codemoss','dependencies');
  const target = join(base,'claude-sdk');
  const npm = join(root,'npm-cli.js');
  const record = join(root,'calls.json');
  const script = (extra='') => fs.writeFileSync(npm,`
    const fs = require('node:fs');
    fs.writeFileSync(${JSON.stringify(record)}, JSON.stringify({ env: process.env, args: process.argv.slice(2), cwd: process.cwd() }));
    const version = process.argv.find(a => a.startsWith('${pkg}@')).split('@').at(-1);
    const path = 'node_modules/${pkg}';
    fs.mkdirSync(path, {recursive:true});
    fs.writeFileSync(path+'/package.json',JSON.stringify({name:'${pkg}',version,main:'sdk.mjs'}));
    fs.writeFileSync(path+'/sdk.mjs','export const test=true');
    ${extra}
  `);
  script();
  let busy = false;
  const workspace = { isTrusted:true, workspaceFolders:[], textDocuments:[] };
  const window = { showWarningMessage:async (_,__,ok)=>ok };
  const { ManagedSdkHandler } = loadHost('src/bridge/handlers/ManagedSdkHandler.ts',
    {workspace,window,env:{language:'en'}},overrides);
  const handler = new ManagedSdkHandler({},()=>busy,detect ? undefined : ()=>({node:process.execPath,npm}),registry);
  let seq = 0;
  function page() {
    const output=[];
    const view={postMessage:r=>{output.push(r);return true;}};
    const binding={page:{view}};
    const send = async (action='read',fields={})=>{
      const requestId='req-'+(++seq);
      const revision = action === 'read' ? undefined : output.at(-1)?.revision;
      await handler.handle({webview:view,event:'managed_sdk',content:JSON.stringify({requestId,revision,action,...fields})},binding);
      return output.find(r=>r.requestId===requestId);
    };
    return {send,view,output};
  }
  return {page,handler,base,root,target,script,record,workspace,window,setBusy:value=>{busy=value;}};
}

function localTools(root) {
  const windows = process.platform === 'win32';
  const install = join(root, 'Node install');
  return {
    install,
    node: join(install, windows ? 'node.exe' : 'bin/node'),
    npm: join(install, windows ? '' : 'lib', 'node_modules/npm/bin/npm-cli.js'),
  };
}

test('SDK upgrade checks the user Node setting before consent and refuses a changed npm after consent', async t => {
  let prompts = 0, launches = 0;
  const {page, root, target, window, workspace, base} = fixture(t, {
    'node:child_process': { spawn() { launches++; throw new Error('unexpected launch'); } },
    'node:fs': { ...fs, lstatSync(file, options) {
      return file.startsWith(root) ? fs.lstatSync(file, options) : undefined;
    } },
  }, undefined, true);
  legacySdk(target);
  const {send} = page();
  const {install, node, npm} = localTools(root);
  workspace.getConfiguration = () => ({ inspect: () => ({globalValue: node}) });
  window.showWarningMessage = async (_, __, ok) => {
    prompts++;
    if (prompts === 1) {
      fs.renameSync(npm, npm + '.old');
      fs.writeFileSync(npm, 'changed');
    }
    return ok;
  };
  assert.equal((await send()).version, high);
  assert.equal((await send('install', {version:low})).status, 'tool');
  assert.equal(prompts, 0);
  fs.mkdirSync(join(node, '..'), {recursive:true});
  fs.mkdirSync(join(npm, '..'), {recursive:true});
  fs.writeFileSync(node, 'fake', {mode:0o755});
  fs.writeFileSync(npm, 'initial');
  await send();
  assert.equal((await send('install', {version:low})).status, 'toolChanged');
  assert.equal(prompts, 1);
  assert.equal(launches, 0);
  assert.deepEqual(fs.readdirSync(base), ['claude-sdk']);
  assert.equal((await send()).version, high);
  workspace.workspaceFolders = [{uri:{scheme:'file',fsPath:install}}];
  assert.equal((await send('install', {version:low})).status, 'tool');
  assert.equal(prompts, 1);
  await send();
  assert.equal((await send('remove')).status, 'success');
  assert.equal(prompts, 2);
});

test('SDK updates with the global Node and paired npm despite a workspace override', async t => {
  const calls = [];
  const {page, root, target, window, workspace} = fixture(t, {
    'node:child_process': { spawn(executable, args, options) {
      calls.push([executable, args[0], options.shell]);
      return spawn(process.execPath, args, options);
    } },
  }, undefined, true);
  legacySdk(target);
  const {node, npm} = localTools(root);
  fs.mkdirSync(join(node, '..'), {recursive:true});
  fs.mkdirSync(join(npm, '..'), {recursive:true});
  fs.writeFileSync(node, 'fake', {mode:0o755});
  fs.copyFileSync(join(root, 'npm-cli.js'), npm);
  workspace.getConfiguration = () => ({ inspect: () => ({globalValue: node, workspaceValue: join(root, 'project/node')}) });
  let detail;
  window.showWarningMessage = async (_, options, ok) => { detail=options.detail; return ok; };
  const {send, output} = page();
  await send();
  assert.equal((await send('install', {version:low})).version, low);
  assert.deepEqual(calls, [[node, npm, false]]);
  assert.ok(detail.includes(node));
  assert.doesNotMatch(detail, /backup-\*|reload/i);
  assert.ok(!JSON.stringify(output).includes('Node install'));
});

test('SDK launch errors identify the failed stage without leaking process details or replacing files', async t => {
  const {page, target, base} = fixture(t, {
    'node:child_process': { spawn() { throw new Error('secret-launch-diagnostic'); } },
  });
  legacySdk(target);
  const {send, output} = page();
  await send();
  assert.equal((await send('install', {version:low})).status, 'npmStart');
  assert.doesNotMatch(JSON.stringify(output), /secret-launch-diagnostic/);
  assert.equal((await send()).version, high);
  assert.deepEqual(fs.readdirSync(base), ['claude-sdk']);
});

test('G8 SDK installs exact versions with an isolated npm and retains prior installations on change and removal',async t=>{
  const {page,base,target,record}=fixture(t);
  const {send,output}=page();
  assert.equal((await send()).version,null);
  assert.equal((await send('install',{version:high})).version,high);
  const {env,args,cwd}=JSON.parse(fs.readFileSync(record));
  assert.equal(env.ANTHROPIC_API_KEY,undefined);
  assert.equal(env.npm_config_foo,undefined);
  assert.ok(env.HOME.startsWith(base) && cwd.startsWith(base) && !cwd.startsWith(target));
  for(const arg of [pkg+'@'+high,'--ignore-scripts','--no-bin-links','--registry=https://registry.npmjs.org/']) assert.ok(args.includes(arg));
  const switched=await send('install',{version:low});
  assert.equal(switched.version,low);
  const versionAt=folder=>JSON.parse(fs.readFileSync(join(folder,'node_modules',pkg,'package.json'))).version;
  assert.equal(versionAt(join(base,switched.backup)),high);
  const removed=await send('remove');
  assert.equal(removed.version,null);
  assert.equal(versionAt(join(base,removed.backup)),low);
  assert.equal(fs.existsSync(target),false);
  assert.equal(JSON.stringify(output).includes('secret-test-key'),false);
});

test('G8 rejects arbitrary npm inputs, stale pages, active sessions, offline mutation and late approvals',async t=>{
  const {page,target,record,window,workspace,handler,setBusy}=fixture(t);
  const p=page();
  const {revision}=await p.send();
  const install={version:high};
  assert.notEqual((await page().send('install',{revision,...install})).status,'success');
  for (const bad of [{version:'latest'},{version:'0.3.311 --help'},{...install,path:target},{...install,package:'another'}]) {
    await p.send();
    assert.notEqual((await p.send('install',bad)).status,'success');
  }
  setBusy(true);
  await p.send();
  assert.equal((await p.send('install',install)).status,'busy');
  setBusy(false);
  for(const key of ['CCGUI_OFFLINE','CCGUI_OFFLINE_PREVIEW']) {
    process.env[key]='1';
    await p.send();
    assert.equal((await p.send('install',install)).status,'offline');
    delete process.env[key];
  }
  workspace.isTrusted=false;
  assert.equal((await p.send()).status,'untrusted');
  workspace.isTrusted=true;
  await p.send();
  window.showWarningMessage=async(_,__,ok)=>{handler.release(p.view);return ok;};
  assert.equal(await p.send('install',install),undefined);
  assert.equal(fs.existsSync(record) || fs.existsSync(target),false);
});

test('G8 failed npm, wrong version, incomplete stage or external change keeps the old SDK',async t=>{
  const {page,target,base,script}=fixture(t);
  const {send,output}=page();
  await send();
  await send('install',{version:high});
  const entry=join(target,'node_modules',pkg,'sdk.mjs');
  for(const extra of ["console.error('private-npm-error');process.exit(1)","fs.unlinkSync(path+'/sdk.mjs')",
    "fs.mkdirSync('node_modules/.bin');fs.symlinkSync('../@anthropic-ai/claude-agent-sdk/sdk.mjs','node_modules/.bin/cli')",
    "fs.writeFileSync(path+'/package.json',JSON.stringify({name:'bad',version}))",
    "fs.writeFileSync(path+'/package.json',JSON.stringify({name:'"+pkg+"',version:'0.3.311'}))"]) {
    script(extra);
    await send();
    assert.equal((await send('install',{version:low})).status,extra.includes('private-npm-error')?'npm':'package');
    assert.equal(fs.readFileSync(entry,'utf8'),'export const test=true');
    assert.deepEqual(fs.readdirSync(base),['claude-sdk']);
  }
  assert.equal(JSON.stringify(output).includes('private-npm-error'),false);
  script('fs.writeFileSync('+JSON.stringify(entry)+',"external")');
  await send();
  assert.equal((await send('install',{version:low})).status,'changed');
  assert.equal(fs.readFileSync(entry,'utf8'),'external');
  process.env.CCGUI_OFFLINE='1';
  await send();
  assert.equal((await send('remove')).status,'offline');
  assert.equal(fs.readFileSync(entry,'utf8'),'external');
});

test('G8 rejects malformed installs and symlinked storage without following them',async t=>{
  const {page,base,target,root}=fixture(t);
  const {send}=page();
  fs.mkdirSync(base,{recursive:true});
  fs.symlinkSync(root,target,'junction');
  assert.equal((await send()).status,'unsafe');
  fs.unlinkSync(target);
  fs.mkdirSync(target);
  fs.writeFileSync(join(target,'package.json'),'{');
  assert.equal((await send()).status,'unsafe');
  assert.equal(fs.readFileSync(join(target,'package.json'),'utf8'),'{');
});

test('npm success without the matching native Claude executable never replaces the working SDK', async t => {
  const {page,target,script,base} = fixture(t);
  legacySdk(target);
  const {send} = page();
  const native = pkg + '-' + process.platform + '-' + process.arch;
  const declare = `
    const native = '${native}';
    const bin = 'node_modules/' + native;
    fs.writeFileSync(path+'/package.json',JSON.stringify({name:'${pkg}',version,optionalDependencies:{[native]:version}}));
  `;
  const binary = `
    fs.mkdirSync(bin,{recursive:true});
    fs.writeFileSync(bin + '/${process.platform === 'win32' ? 'claude.exe' : 'claude'}','test', {mode:0o755});
  `;
  for (const extra of ['', binary + "fs.writeFileSync(bin+'/package.json', JSON.stringify({name:native,version:'0.3.1'}))"]) {
    script(declare + extra);
    assert.equal((await send()).version, high);
    assert.equal((await send('install',{version:low})).status, 'runtime');
    assert.equal(fs.readFileSync(join(target,'node_modules',pkg,'sdk.mjs'),'utf8'), 'existing SDK');
    assert.deepEqual(fs.readdirSync(base), ['claude-sdk']);
  }
  script(declare + binary + "fs.writeFileSync(bin+'/package.json', JSON.stringify({name:native,version}))");
  await send();
  assert.equal((await send('install',{version:low})).version, low);
});

for(const conflict of [false,true]) {
  test('G8 compensates only an unchanged target after second rename fails, external target='+conflict,async t=>{
    let fail = false;
    const {page,base,target}=fixture(t,{'node:fs':{ ...fs, renameSync(from,to) {
      if (fail && from.endsWith('install')) {
        if (conflict) {
          fs.mkdirSync(to);
          fs.writeFileSync(join(to,'external'),'user');
        }
        throw new Error('fixture rename failure');
      }
      fs.renameSync(from,to);
    }}});
    const {send}=page();
    await send();
    assert.equal((await send('install',{version:high})).status,'success');
    fail = true;
    const changed=await send('install',{version:low});
    assert.equal(changed.status,conflict?'retained':'replace');
    const [backup] = fs.readdirSync(base).filter(n=>n.startsWith('claude-sdk.backup-'));
    if (conflict) assert.equal(fs.readFileSync(join(target,'external'),'utf8'),'user');
    else assert.equal(backup,undefined);
    const path = conflict ? join(base,backup) : target;
    assert.equal(JSON.parse(fs.readFileSync(join(path,'node_modules',pkg,'package.json'))).version,high);
  });
}

test('G8 revalidates activity, unsaved documents and trust after native confirmation',async t=>{
  const {page,window,workspace,setBusy,target}=fixture(t);
  const {send}=page();
  await send();
  await send('install',{version:high});
  window.showWarningMessage=async(_,__,ok)=>{setBusy(true);return ok;};
  assert.equal((await send('remove')).status,'busy');
  setBusy(false);
  await send();
  window.showWarningMessage=async(_,__,ok)=>{
    workspace.textDocuments=[{isDirty:true,uri:{scheme:'file',fsPath:join(target,'package.json')}}];
    return ok;
  };
  assert.equal((await send('remove')).status,'changed');
  workspace.textDocuments=[];
  await send();
  window.showWarningMessage=async(_,__,ok)=>{workspace.isTrusted=false;return ok;};
  assert.equal((await send('remove')).status,'untrusted');
  assert.equal(fs.existsSync(target),true);
});

test('G8 cancellation stops a staged npm request without committing or sending a late success',async t=>{
  const {page,handler,base,target,record,script}=fixture(t);
  const p=page();
  await p.send();
  script('setTimeout(()=>process.exit(0),30000)');
  const request=p.send('install',{version:high});
  try {
    for(let i=0;i<200 && !fs.existsSync(record);i++) await new Promise(resolve=>setTimeout(resolve,10));
    assert.ok(fs.existsSync(record));
  } finally {
    handler.release(p.view);
  }
  assert.equal(await request,undefined);
  assert.equal(fs.existsSync(target),false);
  assert.deepEqual(fs.readdirSync(base),[]);
  assert.equal(p.output.length,1);
});

function legacySdk(target) {
  const modules = join(target, 'node_modules');
  const sdk = join(modules, pkg);
  fs.mkdirSync(sdk, { recursive: true });
  fs.writeFileSync(join(sdk, 'package.json'), JSON.stringify({
    name: pkg, version: high, exports: { '.': { types: './sdk.d.ts', default: './sdk.mjs' } },
  }));
  fs.writeFileSync(join(sdk, 'sdk.mjs'), 'existing SDK');
  fs.mkdirSync(join(modules, '.bin'));
  for (const [name, file] of [['node-which', 'which/bin/node-which'], ['anthropic-ai-sdk', '@anthropic-ai/sdk/bin/cli']]) {
    fs.mkdirSync(join(modules, file, '..'), { recursive: true });
    fs.writeFileSync(join(modules, file), 'existing bin');
    fs.symlinkSync('../' + file, join(modules, '.bin', name));
  }
  return join(modules, '.bin', 'node-which');
}

const latest = '0.3.351';
function metadata() {
  const versions = [latest, '0.3.350', '0.3.360-beta.1', '0.3.99', '0.3.250', '0.3.333', '0.3.344'];
  return {
    name: pkg, 'dist-tags': { latest },
    versions: {
      ...Object.fromEntries(versions.map(version => [version, {name:pkg, version}])),
      '0.3.333': {name:pkg, version:'0.3.333', deprecated:'not supported'},
      '0.3.344': {name:'another', version:'0.3.344'},
    },
  };
}

test('queries the fixed SDK registry and binds selectable releases to the requesting page and revision', async t => {
  const queries = [];
  const {page,target,record,base} = fixture(t, {}, async (url, options) => {
    queries.push({url,options});
    return Response.json(metadata());
  });
  legacySdk(target);
  const a = page(), b = page();
  const local = await a.send();
  await b.send();
  assert.equal(queries.length, 0);
  const catalog = await a.send('versions');
  assert.equal(catalog.status, 'success');
  assert.equal(catalog.latestVersion, latest);
  assert.equal(catalog.version, high);
  assert.deepEqual(catalog.versions, [latest, '0.3.350', high, '0.3.250', low]);
  assert.equal(queries.length, 1);
  assert.equal(decodeURIComponent(queries[0].url), 'https://registry.npmjs.org/' + pkg);
  assert.equal(queries[0].options.redirect, 'error');
  assert.equal((await b.send('install', {version:latest})).status, 'invalid');
  assert.equal((await b.send('versions', {revision:local.revision})).status, 'changed');
  assert.equal(queries.length, 1);
  assert.equal(fs.existsSync(record), false);
  const changed = await a.send('install', {version:latest});
  assert.equal(changed.version, latest);
  assert.equal(changed.latestVersion, latest);
  assert.ok(JSON.parse(fs.readFileSync(record)).args.includes(pkg+'@'+latest));
  assert.equal(fs.readFileSync(join(base,changed.backup,'node_modules',pkg,'sdk.mjs'),'utf8'), 'existing SDK');
  assert.equal((await a.send('install', {version:'0.3.350'})).version, '0.3.350');
});

test('failed, inconsistent and offline registry responses cannot authorize new installs or claim an update', async t => {
  const registry = t.mock.fn();
  const {page,target,record} = fixture(t, {}, registry);
  legacySdk(target);
  const {send,output} = page();
  for (const response of [
    () => { throw new Error('private-network-error'); },
    () => new Response('{'),
    () => new Response(' '.repeat(4 * 1024 * 1024) + JSON.stringify(metadata())),
    () => Response.json({...metadata(), name:'another'}),
    () => Response.json({...metadata(), 'dist-tags':{latest:'0.3.360-beta.1'}}),
    () => Response.json({...metadata(), 'dist-tags':{latest:'1.2.3'}}),
    () => Response.json(metadata(), {status:500}),
  ]) {
    registry.mock.mockImplementation(response);
    await send();
    const result = await send('versions');
    assert.equal(result.status, 'success');
    assert.equal(result.source, 'fallback');
    assert.equal(result.latestVersion, undefined);
    assert.deepEqual(result.versions, [high,low]);
    assert.equal(result.version, high);
    assert.equal((await send('install', {version:latest})).status, 'invalid');
  }
  const count = registry.mock.callCount();
  process.env.CCGUI_OFFLINE = '1';
  await send();
  assert.equal((await send('versions')).offline, true);
  assert.equal(registry.mock.callCount(), count);
  assert.equal(JSON.stringify(output).includes('private-network-error'), false);
  assert.equal(fs.existsSync(record), false);
  assert.equal(fs.readFileSync(join(target,'node_modules',pkg,'sdk.mjs'),'utf8'), 'existing SDK');
});

test('a timed out registry request returns the built-in choices and still permits a confirmed rollback', async t => {
  const {page,target} = fixture(t, {}, (_, {signal}) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), {once:true});
  }));
  legacySdk(target);
  const {send} = page();
  await send();
  t.mock.timers.enable({apis:['setTimeout']});
  const query = send('versions');
  t.mock.timers.tick(8_000);
  const result = await query;
  t.mock.timers.reset();
  assert.equal(result.error, 'NPM_QUERY_TIMEOUT');
  assert.equal(result.source, 'fallback');
  assert.equal(result.version, high);
  assert.equal((await send('install', {version:low})).version, low);
});

test('superseded version checks cannot replace a newer preview or its installation permissions', async t => {
  let finish, signal;
  const {page,record} = fixture(t, {}, (_,options) => {
    signal = options.signal;
    return new Promise(resolve => { finish = resolve; });
  });
  const {send,output} = page();
  await send();
  const pending = send('versions');
  const current = await send();
  assert.equal(signal.aborted, true);
  finish(Response.json(metadata()));
  assert.equal(await pending, undefined);
  assert.equal(output.at(-1), current);
  assert.equal((await send('install',{version:latest})).status, 'invalid');
  assert.equal(fs.existsSync(record), false);
});

test('reads existing npm bin links and preserves them in the SDK backup', async t => {
  const {page,base,target,record} = fixture(t);
  legacySdk(target);
  const {send} = page();
  const result = await send();
  assert.equal(result.status, 'success');
  assert.equal(result.version, high);
  assert.equal(fs.existsSync(record), false);
  const switched = await send('install', {version:low});
  assert.equal(switched.version, low);
  assert.equal(fs.readFileSync(join(base, switched.backup, 'node_modules/.bin/node-which'), 'utf8'), 'existing bin');
});

test('rejects escaped, chained or broken npm links and rechecks link targets before SDK removal', async t => {
  const {page,base,target,root,record} = fixture(t);
  const link = legacySdk(target);
  const outside = join(root, 'outside');
  fs.writeFileSync(outside, 'untouched');
  const {send} = page();
  const redirect = file => {
    fs.unlinkSync(link);
    fs.symlinkSync(file, link);
  };
  for (const file of [outside, '../../../../outside', '../which/bin/../../../../../../outside',
    '../.bin/anthropic-ai-sdk', '../which/bin/missing', '../which/bin']) {
    redirect(file);
    assert.equal((await send()).status, 'unsafe');
    assert.equal((await send('remove')).status, 'changed');
  }
  redirect('../which/bin/node-which');
  assert.equal((await send()).version, high);
  redirect('../@anthropic-ai/sdk/bin/cli');
  assert.equal((await send('remove')).status, 'changed');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'untouched');
  assert.equal(fs.existsSync(record), false);
  assert.deepEqual(fs.readdirSync(base), ['claude-sdk']);
  assert.equal(fs.readFileSync(join(target, 'node_modules', pkg, 'sdk.mjs'), 'utf8'), 'existing SDK');
});
