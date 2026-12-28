import test from 'node:test';
import assert from 'node:assert/strict';
import { utimesSync, mkdtempSync, realpathSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { loadHost } from './test/load-host.mjs';
import { installCliF, startDshF } from './test/cli-f.mjs';
import { pathToFileURL } from 'node:url';
import { database, field, installCliHistoryF } from './test/cli-history-f.mjs';

function setup(t, overrides = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'cli-f-')));
  const home = join(root,'home');
  mkdirSync(home);
  const workspace = join(root,'P','same'), other = join(root,'Q','same');
  const previous = { ...process.env };
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, { TMPDIR:previous.TMPDIR||tmpdir(), HOME:home, USERPROFILE:home, CODEX_HOME:join(home,'.codex'), CLAUDE_CONFIG_DIR:join(home,'.claude') });
  t.after(() => { for (const key of Object.keys(process.env)) delete process.env[key]; Object.assign(process.env,previous); rmSync(root,{recursive:true,force:true}); });
  assert.equal(homedir(), home);
  for (const target of [workspace,other,process.env.CODEX_HOME,process.env.CLAUDE_CONFIG_DIR]) {
    mkdirSync(target, {recursive:true});
    assert.ok(realpathSync(target).startsWith(root + sep));
  }
  mkdirSync(join(home,'.codemoss'));
  writeFileSync(join(home,'.codemoss/config.json'),'{}');
  Object.assign(process.env,installCliF(home,workspace),{ ZCODE_HOME:join(home,'.zcode'), DSH_HOME:join(home,'.dsh') });
  installCliHistoryF(home,other);
  const { HistoryService } = loadHost('src/bridge/services/HistoryService.ts',
    { workspace:{ getConfiguration:()=>({ get:()=>process.execPath }) } },overrides);
  const { PreviewHistoryHandler } = loadHost('src/bridge/handlers/HistoryHandler.ts');
  const state = new Map();
  const context = { extensionPath:process.cwd(),
    globalState:{ get:(key,fallback)=>state.get(key) ?? fallback, update:async (key,value)=>state.set(key,value) } };
  const service = new HistoryService(context,{appendLine() {}},()=>{},()=>workspace);
  const handler = new PreviewHistoryHandler(() => true,()=>service,()=>({
    listed(){ throw new Error('Codex fallback'); },
  }));
  const data = [];
  const webview = { postMessage:msg=>data.push(msg) };
  const binding = { page:{view:webview},cwd:workspace,sessionId:'unchanged',provider:'pi' };
  async function list(provider,content=provider) {
    binding.provider = provider;
    data.length=0;
    await handler.handle({event:'load_history_data',webview,content},binding);
    const msg = data.find(row=>row.type==='history_data');
    return msg && JSON.parse(msg.content);
  }
  const read = (id,signal=new AbortController().signal)=>service.readCliPreview(binding,id,signal);
  return { list,read,workspace,other,binding,home,service,webview,handler,state,data };
}

for (const provider of ['dsh','zcode','grok','kimi','pi','opencode','omp','minimax','gemini']) {
  test(provider + ' verifies workspace and native ownership before replaying history',async t=>{
    const {list,read,workspace,other,binding,home} = setup(t);
    if (provider==='dsh') {
      const close = await startDshF(home,workspace);
      t.after(close);
    }
    const result = await list(provider);
    assert.equal(result?.success,true);
    assert.equal(result.provider,provider);
    assert.equal(result.sessions.length,['pi','opencode'].includes(provider) ? 2 : 1);
    assert.ok(result.sessions.every(row=>row.cwd===workspace && row.provider===provider));
    assert.equal(new Set(result.sessions.map(row=>row.sessionId)).size,result.sessions.length);
    const row = result.sessions.find(s=>provider==='pi' ? /older/.test(s.title)
      : provider==='opencode' ? /SQLite/.test(s.title) : true);
    assert.ok(row);
    const snapshot = await read(row.sessionId);
    assert.ok(snapshot?.rows.length);
    assert.equal(snapshot.rows[0].type,'user');
    if (['kimi','pi','opencode','minimax'].includes(provider)) {
      const blocks = snapshot.rows.flatMap(r=>r.raw.message.content);
      assert.deepEqual(blocks.filter(b=>b.type!=='text').map(b=>b.type),['thinking','tool_use','tool_result']);
      assert.equal(blocks.at(-1).content,'offline result');
    }
    if (provider==='zcode') assert.equal(snapshot.model,'sample');
    if (provider==='gemini') assert.match(JSON.stringify(snapshot.rows),/thinking/);
    if (provider==='opencode') {
      const json = await read(result.sessions.find(s=>/JSON/.test(s.title)).sessionId);
      assert.equal(json.rows[0].content,'JSON sample');
      assert.deepEqual(readdirSync(join(home,'.local/share/opencode')).sort(),['opencode.db','storage']);
    }
    if (provider==='pi') {
      const root=join(home,'.pi/agent/sessions');
      const recent = readdirSync(root,{recursive:true}).find(file=>file.includes('recent'));
      const before = readFileSync(join(root,recent));
      const { buildPiArgs } = await import('../ai-bridge/services/pi/message-service.js');
      const args=buildPiArgs({message:'continue',sessionId:row.sessionId});
      assert.equal(args[args.indexOf('--session')+1],row.sessionId);
      assert.deepEqual(readFileSync(join(root,recent)),before);
    }
    assert.equal(await list(provider,'claude'),undefined);
    assert.equal(await read('../bad'),undefined);
    assert.equal(await read(row.sessionId,AbortSignal.abort()),undefined);
    binding.cwd = other;
    assert.equal(await read(row.sessionId),undefined);
    assert.equal(binding.sessionId,'unchanged');
  });
}

test('malformed logs retain other sessions, a broken database never looks like a successful empty list',async t=>{
  const {home,list,read} = setup(t);
  const root=join(home,'.pi/agent/sessions');
  const files=readdirSync(root,{recursive:true}).filter(name=>name.endsWith('.jsonl'));
  for (const file of files.filter(name=>name.includes('older'))) appendFileSync(join(root,file),'{"truncated":');
  for (const file of files.filter(name=>name.includes('recent'))) writeFileSync(join(root,file),'broken');
  const pi = await list('pi');
  assert.equal(pi.sessions.length,1);
  assert.ok((await read(pi.sessions[0].sessionId)).rows.length);
  writeFileSync(join(home,'.local/share/opencode/opencode.db'),'broken SECRET');
  const partial=await list('opencode');
  assert.equal(partial.partial,true);
  rmSync(join(home,'.local/share/opencode/storage'),{recursive:true});
  const failure=await list('opencode');
  assert.equal(failure.success,false);
  assert.ok(failure.error);
  assert.doesNotMatch(failure.error,/SECRET/);
});

test('ZCode authentication failure is not an empty success and never exposes app-server errors', async t => {
  const {list} = setup(t);
  writeFileSync(process.env.ZCODE_CLI_PATH, `
    require('node:readline').createInterface({input:process.stdin}).on('line',line=>{
      const {id}=JSON.parse(line);
      console.log(JSON.stringify({id,error:{code:-32000,message:'SECRET'}}));
    });`);
  const response = await list('zcode');
  assert.equal(response.success,false);
  assert.ok(response.error);
  assert.doesNotMatch(response.error,/SECRET/);
});

test('native SQLite absence is explicit, JSON histories remain usable',async t=>{
  const {list}=setup(t,{'node:sqlite':{}});
  const unavailable=await list('gemini');
  assert.equal(unavailable.success,false);
  assert.match(unavailable.error,/SQLite unavailable/);
  const other=await list('opencode');
  assert.equal(other.success,true);
  assert.equal(other.partial,true);
  assert.ok(other.sessions.some(row=>row.title.includes('JSON')));
});

test('CLI list evidence expires on refresh and cannot authorize a repository read', async t=>{
  const {list,handler,webview,binding,state}=setup(t);
  const before=await list('pi');
  const sessionId=before.sessions[0].sessionId;
  const after=await list('pi');
  const rename = listId=>handler.handle({event:'update_history_title',webview,confirmed:true,
    content:JSON.stringify({sessionId,listId,provider:'pi',title:'renamed'})},binding);
  assert.equal(await rename(before.listId),false);
  assert.equal(await handler.handle({event:'read_repository_history',webview,content:'{}'},binding),false);
  assert.equal(state.size,0);
  assert.equal(await rename(after.listId),true);
  assert.equal((await list('pi')).sessions.find(s=>s.sessionId===sessionId).title,'renamed');
  assert.equal(state.size,1);
});

test('a superseded history query cannot publish over its replacement',async t=>{
  const {handler,binding,webview,data}=setup(t);
  binding.provider='kimi';
  const query=()=>handler.handle({event:'load_history_data',webview,content:'kimi'},binding);
  const first=query();
  const second=query();
  assert.deepEqual(await Promise.all([first,second]),[false,true]);
  assert.equal(data.length,1);
  assert.equal(JSON.parse(data[0].content).success,true);
});

test('confirmed CLI history returns only this request and leaves message totals to the rows',async t=>{
  const {list,home}=setup(t);
  const requestId='11111111-1111-4111-8111-111111111111';
  const request=provider=>JSON.stringify({provider,requestId});
  const result=await list('pi',request('pi'));
  assert.equal(result?.cliRequestId,requestId);
  assert.ok(result.sessions.every(row=>row.messageCount>1));
  assert.equal(result.total,undefined);
  assert.equal(await list('pi',request('grok')),undefined);
  assert.equal(await list('pi',JSON.stringify({provider:'pi',requestId:17})),undefined);
  writeFileSync(join(home,'.local/share/opencode/opencode.db'),'broken');
  rmSync(join(home,'.local/share/opencode/storage'),{recursive:true});
  const failure=await list('opencode',request('opencode'));
  assert.equal(failure.success,false);
  assert.equal(failure.cliRequestId,requestId);
});

test('a CLI bookmark is scoped to the workspace and actual provider home',async t=>{
  const {binding,home,workspace}=setup(t);
  const {HistoryRecovery}=loadHost('src/bridge/services/HistoryRecovery.ts');
  const state=new Map();
  const recovery = new HistoryRecovery({workspaceState:{get:key=>state.get(key),update:(key,v)=>state.set(key,v)}});
  const panel='12345678-1234-4321-8321-010101010101';
  binding.panelId=panel;
  binding.workspace=workspace;
  await recovery.remember(binding);
  const id={ccguiPanel:panel,provider:'claude'};
  assert.deepEqual(recovery.bookmark(binding,id),{provider:'pi',id:'unchanged'});
  assert.equal(recovery.bookmark({...binding,cwd:home},id),undefined);
  process.env.PI_CODING_AGENT_SESSION_DIR=join(home,'alternate');
  assert.equal(recovery.bookmark(binding,id),undefined);
});

test('Kimi lists conversational rows only and replays loop events in wire order', async t => {
  const { list, read, binding } = setup(t);
  const [{ sessionId }] = (await list('kimi')).sessions;
  const file = join(process.env.KIMI_CODE_HOME, 'sessions', 'wd_' + sessionId.slice('session_'.length),
    sessionId, 'agents/main/wire.jsonl');
  const append = (role, content) => ({ type: 'context.append_message', message: { role, content } });
  const loop = event => ({ type: 'context.append_loop_event', event });
  const wire = [
    append('user', 'again'), { type: 'turn.prompt', input: ['again'] },
    loop({ type: 'content.part', part: { type: 'think', think: 'plan' } }),
    loop({ type: 'content.part', part: { type: 'text', text: 'reply' } }),
    append('assistant', 'reply'),
    loop({ type: 'tool.call', toolCallId: 'a', name: 'Read', args: { file: 'f' } }),
    loop({ type: 'tool.call', uuid: 'b', name: 'Read' }),
    append('tool', 'duplicate'),
    loop({ type: 'tool.result', toolCallId: 'b', result: { error: 'failed' } }),
    loop({ type: 'tool.result', toolCallId: 'a', result: { output: 'file\n contents' } }),
    append('user', [{ type: 'text', text: 'again' }]),
  ].map(row => JSON.stringify(row)).join('\n');
  writeFileSync(file, wire);
  assert.equal((await list('kimi')).sessions[0].messageCount, 3);
  const { rows } = await read(sessionId);
  const blocks = rows.map(row => row.raw.message.content[0]);
  assert.deepEqual(blocks.map(b => b.type), ['text','thinking','text','tool_use','tool_use','tool_result','tool_result','text']);
  assert.deepEqual(blocks.slice(3, 7).map(b => b.id ?? b.tool_use_id), ['a','b','b','a']);
  assert.equal(blocks[5].is_error, true);
  assert.equal(blocks[5].content, 'failed');
  assert.equal(blocks[6].content, 'file contents');
  assert.equal(rows.at(-1).raw.uuid, 'kimi-user-4');
  assert.deepEqual((await read(sessionId)).rows, rows);
  assert.equal(readFileSync(file, 'utf8'), wire);
  assert.equal(binding.sessionId, 'unchanged');
});

test('Kimi skips malformed lines, recovers prompts and bounds fallback tool results', async t => {
  const { list, read } = setup(t);
  const [{ sessionId }] = (await list('kimi')).sessions;
  const file = join(process.env.KIMI_CODE_HOME, 'sessions', 'wd_' + sessionId.slice('session_'.length),
    sessionId, 'agents/main/wire.jsonl');
  const lines = [
    { type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'text', text: ' ' } } },
    { type: 'turn.prompt', input: ['first', { text: 'second' }] },
    { type: 'context.append_loop_event', event: { type: 'tool.call', args: false } },
    { type: 'context.append_loop_event', event: { type: 'tool.result', isError: true, result: { output: [1,2] } } },
    { type: 'context.append_loop_event', event: { type: 'tool.result', result: 'x'.repeat(20001) } },
    { type: 'context.append_loop_event', event: { type: 'tool.result', result: null } },
  ];
  writeFileSync(file, '{bad\n'.repeat(32) + lines.map(row => JSON.stringify(row)).join('\n'));
  assert.equal(await read(sessionId, AbortSignal.abort()), undefined);
  const { rows } = await read(sessionId);
  assert.equal(rows.length, 5);
  assert.equal(rows[4].raw.message.content[0].content, '');
  assert.equal(rows[0].raw.uuid, 'kimi-prompt-1');
  assert.equal(rows[0].content, 'first\nsecond');
  const [, call, result, large] = rows.map(row => row.raw.message.content[0]);
  assert.deepEqual(call, { type: 'tool_use', id: 'kimi-tool-2', name: 'tool', input: {} });
  assert.equal(result.tool_use_id, 'kimi-tool-3');
  assert.equal(result.content, '[1,2]');
  assert.equal(result.is_error, true);
  assert.equal(large.content, 'x'.repeat(19999) + '…');
});

test('Gemini resolves only native child receipts in the bound workspace and retires late reads', async t => {
  const { home, workspace, other, binding, handler, data, webview, service } = setup(t);
  const dir = join(home, '.gemini/antigravity-cli/conversations');
  const parent = 'aaaaaaaa-1111-1111-1111-111111111111';
  const a = 'aaaaaaaa-2222-2222-2222-222222222222';
  const b = 'bbbbbbbb-3333-3333-3333-333333333333';
  const foreign = 'cccccccc-4444-4444-4444-444444444444';
  const missing = 'dddddddd-5555-5555-5555-555555555555';
  const tool = Buffer.concat([
    field(5, field(4, Buffer.concat([field(1, 'call'), field(2, 'invoke_subagent')]))),
    field(140, field(2, field(1, 'conversationId=' + a + '\nconversationId=' + a
      + "\nconversation_id='" + b + "'\nconversationId=" + foreign + '\nconversationId=' + missing))),
  ]);
  const db = (id, cwd, rows) => database(dir, id + '.db',
    'CREATE TABLE trajectory_metadata_blob (id INTEGER PRIMARY KEY, data BLOB);'
    + 'CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB);',
    connection => {
      connection.prepare('INSERT INTO trajectory_metadata_blob VALUES(1,?)').run(field(7, pathToFileURL(cwd).href));
      rows.forEach(([type, bytes], index) => connection.prepare('INSERT INTO steps VALUES(?,?,3,?)').run(index, type, bytes));
    });
  db(parent, workspace, [
    [132, tool],
    [101, Buffer.from('[Message] timestamp=0 sender=' + a + ' priority=HIGH content=Answer A')],
    [101, Buffer.from('[Message] timestamp=1 sender=task-1 priority=HIGH content=skip\n'
      + '[Message] timestamp=2 sender=' + b + ' priority=HIGH content=Answer B\nNext line\u007fignored')],
  ]);
  db(b, workspace, [[14, field(19, field(2, 'Prompt B'))]]);
  db(foreign, other, [[14, field(19, field(2, 'private transcript'))]]);
  binding.sessionId = parent;
  binding.provider = 'gemini';
  const send = (event, payload) => handler.handle({ event, webview,
    content: JSON.stringify({ sessionId: parent, provider: 'gemini', ...payload }) }, binding);
  const history = agentId => send('load_subagent_session', { toolUseId: 'call', agentId });
  const request = { requestId: 'q1', agents: [{ toolUseId: 'call', agentId: ' ' + b + ' ' },
    { toolUseId: 'call' }, { toolUseId: 'call--1' }] };
  assert.equal(await send('load_subagent_statuses', request), true);
  const result = JSON.parse(data.at(-1).args[0]);
  assert.equal(result.requestId, 'q1');
  assert.deepEqual(result.statuses.map(item => item.agentId), [b, a, b]);
  assert.equal(result.statuses[0].resultText, 'Answer B\nNext line');
  assert.equal(result.statuses[1].resultText, 'Answer A');
  assert.equal(await history(b), true);
  const reply = JSON.parse(data.at(-1).args[0]);
  assert.equal(reply.messages[0].content, 'Prompt B');
  assert.equal(reply.completed, true);
  assert.equal(await history(foreign), false);
  assert.equal(await history(parent), false);
  assert.equal(await history('../bad'), false);
  assert.equal(await send('load_subagent_session', { toolUseId: 'other', agentId: b }), false);
  assert.equal(await send('load_subagent_statuses', { ...request, sessionId: b }), false);
  assert.doesNotMatch(JSON.stringify(data), /private transcript/);
  const old = new Date(Date.now() - 30 * 60_000);
  utimesSync(join(dir, parent + '.db'), old, old);
  assert.equal(await history(missing), false);
  assert.equal(JSON.parse(data.at(-1).args[0]).completed, false);
  const waiting = [{ toolUseId: 'call--3' }, { toolUseId: 'call--4' }];
  await send('load_subagent_statuses', { requestId: 'q2', agents: [...waiting, { toolUseId: 'call--1' }] });
  assert.deepEqual(JSON.parse(data.at(-1).args[0]).statuses.map(row => row.status), ['running', 'running', 'completed']);
  utimesSync(join(dir, b + '.db'), old, old);
  await send('load_subagent_statuses', { requestId: 'q3', agents: waiting });
  assert.deepEqual(JSON.parse(data.at(-1).args[0]).statuses.map(row => row.status), ['error', 'error']);
  data.length = 0;
  const pending = history(b);
  service.cli.invalidate(webview);
  assert.equal(await pending, false);
  assert.deepEqual(data, []);
  assert.equal(binding.sessionId, parent);
});

for (const scenario of ['no loop', 'prompt before append']) {
  test('Kimi restores a single exchange with ' + scenario, async t => {
    const { list, read, binding } = setup(t);
    const [{ sessionId }] = (await list('kimi')).sessions;
    const file = join(process.env.KIMI_CODE_HOME, 'sessions', 'wd_' + sessionId.slice('session_'.length),
      sessionId, 'agents/main/wire.jsonl');
    const append = (role, content) => ({ type: 'context.append_message', message: { role, content } });
    const rows = scenario === 'no loop'
      ? [append('user', 'first'), append('assistant', 'answer')]
      : [{ type: 'turn.prompt', input: ['first'] }, append('user', 'first'),
        { type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'text', text: 'answer' } } }];
    const wire = rows.map(row => JSON.stringify(row)).join('\n');
    writeFileSync(file, wire);
    const listed = (await list('kimi')).sessions[0].messageCount;
    const shown = (await read(sessionId)).rows.map(row => row.content);
    assert.equal(readFileSync(file, 'utf8'), wire);
    assert.equal(binding.sessionId, 'unchanged');
    assert.deepEqual({ listed, shown }, { listed: 2, shown: ['first', 'answer'] });
  });
}

test('Kimi pairs only matching input records and keeps identical answers in subsequent turns', async t => {
  const { list, read } = setup(t);
  const [{ sessionId }] = (await list('kimi')).sessions;
  const file = join(process.env.KIMI_CODE_HOME, 'sessions', 'wd_' + sessionId.slice('session_'.length),
    sessionId, 'agents/main/wire.jsonl');
  const prompt = { type: 'turn.prompt', input: ['again'] };
  const append = (role, content) => ({ type: 'context.append_message', message: { role, content } });
  const loop = text => ({ type: 'context.append_loop_event', event: { type: 'content.part', part: { type: 'text', text } } });
  const wire = [
    prompt, append('user', ['again', { type: 'attachment', fileName: 'a.txt' }]),
    loop('one'), loop('two'), append('assistant', 'onetwo'),
    append('user', 'again'), prompt, append('assistant', [{ type: 'text', text: 'onetwo' }]),
    prompt, append('user', 'different'), loop('partial'), append('assistant', 'separate'),
  ];
  writeFileSync(file, wire.map(row => JSON.stringify(row)).join('\n'));
  const listed = (await list('kimi')).sessions[0].messageCount;
  const { rows } = await read(sessionId);
  assert.deepEqual(rows.map(row => row.content),
    ['again', 'one', 'two', 'again', 'onetwo', 'again', 'different', 'partial', 'separate']);
  assert.equal(rows[0].raw.message.content[1].fileName, 'a.txt');
  assert.equal(listed, rows.length);
  assert.equal(new Set(rows.map(row => row.raw.uuid)).size, rows.length);
});

test('Gemini siblings reporting in one step keep separate results', async t => {
  const { home, workspace, binding, handler, data, webview } = setup(t);
  const dir = join(home, '.gemini/antigravity-cli/conversations');
  const parent = 'aaaaaaaa-1111-1111-1111-111111111111';
  const a = 'aaaaaaaa-2222-2222-2222-222222222222';
  const b = 'bbbbbbbb-3333-3333-3333-333333333333';
  const tool = Buffer.concat([
    field(5, field(4, Buffer.concat([field(1, 'call'), field(2, 'invoke_subagent')]))),
    field(140, field(2, field(1, 'conversationId=' + a + '\nconversationId=' + b))),
  ]);
  const schema = 'CREATE TABLE trajectory_metadata_blob (id INTEGER PRIMARY KEY,data BLOB);'
    + 'CREATE TABLE steps (idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,step_payload BLOB);';
  database(dir, parent + '.db', schema, db => {
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES(1,?)').run(field(7, pathToFileURL(workspace).href));
    const stmt = db.prepare('INSERT INTO steps VALUES(?,?,3,?)');
    stmt.run(0, 132, tool);
    stmt.run(1, 101, Buffer.from('[Message] timestamp=0 sender=' + a + ' priority=HIGH content=Answer A\nMore\n'
      + '[Message] timestamp=1 sender=task-1 priority=LOW content=ignore\n'
      + '[Message] timestamp=2 sender=' + b + ' priority=HIGH content=Answer B\u007fignored'));
  });
  binding.sessionId = parent;
  binding.provider = 'gemini';
  const content = JSON.stringify({ sessionId: parent, provider: 'gemini', requestId: 'q',
    agents: [{ toolUseId: 'call--0' }, { toolUseId: 'call--1' }] });
  await handler.handle({ event: 'load_subagent_statuses', webview, content }, binding);
  const rows = JSON.parse(data.at(-1).args[0]).statuses;
  assert.equal(binding.sessionId, parent);
  assert.deepEqual(rows.map(r => [r.status, r.resultText]), [['completed', 'Answer A\nMore'], ['completed', 'Answer B']]);
});
