import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { repairProfile } from './test/repair-profile.mjs';
import { loadHost } from './test/load-host.mjs';

async function setupCli(t, seed = false) {
  const { root, env } = repairProfile();
  const previous = { ...process.env };
  function replace(source) {
    for (const key of Object.keys(process.env)) delete process.env[key];
    Object.assign(process.env, source);
  }
  if (seed) {
    const { installCliHistoryF } = await import('./test/cli-history-f.mjs');
    Object.assign(env, installCliHistoryF(env.HOME,join(root,'P')));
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
  assert.equal(messages.findLast(row => row.type === 'mode_received').provider, original.provider);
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
  owner.mode = 'auto';
  await send('get_mode');
  const mode = messages.findLast(row => row.type === 'mode_received');
  assert.equal(mode.content, 'default');
  assert.equal(mode.provider, 'grok');
  owner.mode = 'default';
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

test('F3 Pi opens only a listed native ID and restores through the E transcript', async t => {
  const { send, current, messages } = await setupCli(t, true);
  process.env.PI_BIN = process.env.GROK_BIN;
  assert.equal(await send('create_new_session',{provider:'pi',transitionToken:'pi-new'}),true);
  assert.equal(await send('load_history_data','pi'),true);
  const list = JSON.parse(messages.findLast(row=>row.type==='history_data').content);
  assert.equal(list.sessions.length,2);
  const sessionId = list.sessions.find(row=>row.sessionId.startsWith('older-')).sessionId;
  assert.equal(await send('load_session',{provider:'pi',sessionId,transitionToken:'older'}),true);
  assert.equal(current().sessionId,sessionId);
  assert.equal(messages.findLast(row=>row.type==='history_window').info.provider,'pi');
  const active = current();
  assert.equal(await send('load_session',{provider:'pi',sessionId:'nonexistent',transitionToken:'outside'}),false);
  assert.equal(current(),active);
  assert.equal(await send('load_history_data','claude'),false);
});

test('F3 OpenCode catalog accepts Ollama tags and rejects path noise', async () => {
  const { parseOpenCodeModelsOutput } = await import('../ai-bridge/services/opencode/models-service.js');
  const output = 'C:/x/foo\nhttps://example.invalid/a\nollama/qwen3.6:35b\nollama/qwen3.6:35b';
  assert.deepEqual(parseOpenCodeModelsOutput(output).map(m=>m.id),['ollama/qwen3.6:35b']);
});

test('F1 returns a keyed status map only inside a trusted workspace', async t => {
  const { send, messages, workspace } = await setupCli(t);
  workspace.isTrusted = false;
  assert.equal(await send('get_cli_status'),false);
  workspace.isTrusted = true;
  assert.equal(await send('get_cli_status'),true);
  const status = JSON.parse(messages.findLast(row=>row.name==='updateCliStatus').args[0]);
  assert.equal(status.grok.installed,true);
  assert.equal(status.gemini.installed,false);
  assert.equal(Object.keys(status).length,9);
});

test('F4 pins presets to a DSH session and rejects foreign options and failed saves', async t => {
  const { bridge, send, current } = await setupCli(t);
  process.env.DSH_BIN = process.env.GROK_BIN;
  assert.equal(await send('create_new_session',{provider:'dsh',transitionToken:'first'}),true);
  const owner = current();
  owner.sessionId = 'native-1';
  assert.equal(await send('set_omp_approval_mode','yolo'),false);
  assert.equal(await send('set_dsh_preset','../code'),false);
  assert.equal(await send('set_dsh_preset','code'),true);
  owner.dshPreset = undefined;
  bridge._cliSession.restore(owner);
  assert.equal(owner.dshPreset,'code');
  const save = bridge.context.globalState.update;
  bridge.context.globalState.update = async () => { throw new Error('disk full'); };
  assert.equal(await send('set_dsh_preset','minimal'),false);
  assert.equal(owner.dshPreset,'code');
  assert.equal(await send('send_message',{text:'stale',dshPreset:'minimal'}),false);
  assert.equal(await send('stop_dsh_host'),false);
  bridge.context.globalState.update = save;
  const config = join(process.env.HOME,'.codemoss/config.json');
  writeFileSync(config, JSON.stringify({dsh:{port:3456}}));
  assert.equal(await send('set_dsh_preset','standard'),false);

  assert.equal(owner.dshPreset,'code');
  writeFileSync(config,'{}');
  owner.sessionId = 'native-2';
  owner.dshPreset = undefined;
  bridge._cliSession.restore(owner);
  assert.equal(owner.dshPreset,'');
});

test('F5 verifies agy and fences sandbox rejection, idle limits and quota by binding', async t => {
  const { bridge, send, current, workspace, writes, messages, root } = await setupCli(t);
  const original = current();
  const change = () => send('create_new_session',{provider:'gemini',transitionToken:'new-agy'});
  process.env.GEMINI_BIN = process.env.GROK_BIN;
  assert.equal(await change(),false);
  process.env.GEMINI_BIN = join(root,'home','agy');
  const setVersion = version => writeFileSync(process.env.GEMINI_BIN,
    '#!/bin/sh\nif [ "$1" = "--help" ]; then echo "Antigravity CLI --conversation --effort --sandbox models"; else echo "'+version+'"; fi\n',
    {mode:0o700});
  setVersion('1.1.14');
  assert.equal(await change(),false);
  assert.equal(current(),original);
  assert.match(JSON.stringify(messages), /1\.1\.15/);
  setVersion('1.1.15');
  assert.equal(await change(),true);
  const key = 'geminiIdleReapMinutes';
  const envMinutes = () => bridge._cliSession.environment(current()).GEMINI_IDLE_REAP_MINUTES;
  const setIdle = value => send('set_gemini_idle_reap_minutes',{[key]:value});
  assert.equal(envMinutes(),'30');
  assert.equal(await setIdle(0),true);
  assert.equal(await setIdle(1441),false);
  assert.equal(await setIdle(-1),false);
  assert.equal(await setIdle('5'),false);
  assert.equal(envMinutes(),'0');
  assert.equal(await setIdle(1440),true);
  assert.equal(await send('get_gemini_idle_reap_minutes'),true);
  assert.equal(envMinutes(),'1440');
  assert.equal(await send('get_omp_plan_usage'),false);
  assert.equal(await send('get_gemini_plan_usage','bad'),false);
  assert.equal(await send('set_mode','auto'),true);
  assert.equal(await send('set_gemini_sandbox','on'),false);
  assert.equal(await send('send_message',{text:'old posture'}),false);
  assert.equal(await send('set_gemini_sandbox','true'),true);
  assert.equal(await send('send_message',{text:'mismatch',geminiSandbox:false}),false);
  workspace.isTrusted = false;
  assert.equal(await send('send_message',{text:'blocked'}),false);
  assert.equal(writes.length,0);
});

test('G8 complete catalog includes the native Codex probe without changing F1', async t => {
  const { send, messages, root } = await setupCli(t);
  process.env.CODEX_BIN = join(root, 'home', 'codex');
  writeFileSync(process.env.CODEX_BIN, '#!/bin/sh\necho "codex-cli 0.151.0"\n', { mode: 0o700 });
  assert.equal(await send('get_cli_status','catalog'),true);
  const status = JSON.parse(messages.findLast(row=>row.name==='updateCliStatus').args[0]);
  assert.equal(Object.keys(status).length,10);
  assert.equal(status.codex.id,'codex');
  assert.equal(status.codex.installed,true);
  assert.equal(status.codex.version,'0.151.0');
  assert.equal(status.grok.installed,true);
});

test('Codex catalog distinguishes missing, outdated and unstartable installations without changing settings', async t => {
  const { send, messages, root } = await setupCli(t);
  const config = join(root, 'home', '.codemoss', 'config.json');
  const before = readFileSync(config);
  const cli = join(root, 'home', 'codex');
  process.env.CODEX_BIN = cli;
  async function inspect() {
    assert.equal(await send('get_cli_status', 'catalog'), true);
    return JSON.parse(messages.findLast(row => row.name === 'updateCliStatus').args[0]).codex;
  }
  const missing = await inspect();
  assert.equal(missing.installed, false);
  assert.equal(missing.error, 'missing');
  writeFileSync(cli, '#!/bin/sh\necho "codex-cli 0.142.3"\n', { mode: 0o700 });
  const old = await inspect();
  assert.equal(old.installed, true);
  assert.equal(old.version, '0.142.3');
  assert.equal(old.path, cli);
  assert.equal(old.error, 'old');
  assert.equal(old.minimumVersion, '0.146.0');
  writeFileSync(cli, '#!/bin/sh\necho private-diagnostic >&2\nexit 1\n');
  const failed = await inspect();
  assert.equal(failed.installed, false);
  assert.equal(failed.error, 'failed');
  assert.equal(failed.path, cli);
  assert.doesNotMatch(JSON.stringify(failed), /private-diagnostic/);
  assert.deepEqual(readFileSync(config), before);
});

test('an older CLI scan cannot overwrite a later refresh on the same page', async t => {
  const { workspace, root } = await setupCli(t);
  const replies = [], scans = [];
  const webview = { postMessage: data => replies.push(data) };
  const { CliStatusHandler } = loadHost('src/bridge/handlers/CliStatusHandler.ts', { workspace }, {
    child_process: { execFile(_file, args, _options, callback) {
      if (args[1] !== '--json') return callback(null, '{"reason":"not_found"}');
      scans.push(version => callback(null, JSON.stringify({
        command: [join(root, 'home', 'codex')], versionLine: 'codex-cli ' + version,
      })));
    } },
  });
  const handler = new CliStatusHandler({ extensionContext: { extensionPath: process.cwd() } });
  const scan = (view = webview) => handler.handle({ event: 'get_cli_status', content: 'catalog', webview: view });
  const other = [];
  const first = scan(), second = scan(), separate = scan({ postMessage: data => other.push(data) });
  scans[1]('0.179.0');
  await second;
  scans[0]('0.142.3');
  await first;
  scans[2]('0.153.0');
  await separate;
  assert.deepEqual(replies.map(row => JSON.parse(row.args[0]).codex.version), ['0.179.0']);
  assert.deepEqual(other.map(row => JSON.parse(row.args[0]).codex.version), ['0.153.0']);
});
