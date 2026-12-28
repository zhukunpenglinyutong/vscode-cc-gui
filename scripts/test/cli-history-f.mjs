import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

// The Node 20 package check still needs real database files to exercise
// the host's unsupported-SQLite response. WASM only builds test fixtures.
const sqlite = process.getBuiltinModule('node:sqlite');
const wasm = sqlite ? undefined : await createRequire(new URL('../../ai-bridge/package.json', import.meta.url))('sql.js')();

export function field(index, data) {
  const bytes = Buffer.from(data);
  const length = bytes.length < 128 ? [bytes.length] : [128 + bytes.length % 128, bytes.length >> 7];
  const tag = index * 8 + 2;
  return Buffer.concat([Buffer.from(tag < 128 ? [tag] : [128 + tag % 128, tag >> 7]), Buffer.from(length), bytes]);
}

export function database(dir, file, schema, seed) {
  mkdirSync(dir, { recursive:true });
  const target = join(dir, file);
  if (wasm) {
    const db = new wasm.Database();
    try {
      db.exec(schema);
      seed({ prepare: sql => ({ run: (...args) => db.run(sql, args) }) });
      writeFileSync(target, db.export(), { flag:'wx' });
    } finally {
      db.close();
    }
    return;
  }
  const db = new sqlite.DatabaseSync(target);
  try {
    db.exec(schema);
    seed(db);
  } finally {
    db.close();
  }
}

// Fixtures share a home across workspaces, as real CLIs do. DSH and ZCode are RPC fixtures.
export function installCliHistoryF(home, workspace) {
  const root = realpathSync(dirname(home));
  if (realpathSync(home) !== join(root,'home') || !realpathSync(workspace).startsWith(root + sep)) {
    throw new Error('Expected an isolated test home');
  }
  const key = createHash('sha256').update(workspace).digest('hex').slice(0, 12);
  const title = name => 'phase-f ' + name + ' ' + key;
  const sessionId = 'session_' + key;
  const now = Date.now();
  function write(relative, ...rows) {
    const file = join(home, relative);
    mkdirSync(join(file,'..'), { recursive:true });
    if (!realpathSync(join(file,'..')).startsWith(realpathSync(home) + sep)) throw new Error('outside test home');
    writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n', {flag:'wx'});
  }
  const prompt = name => ({ role:'user', content:[{ type:'text', text:title(name) }] });
  const answer = { role:'assistant', content:[{ type:'thinking', thinking:'thinking' },
    { type:'text', text:'offline response' }, { type:'toolCall', id:'tool_1', name:'read', arguments:{ path:'one.js' } }] };
  const result = { role:'toolResult', toolCallId:'tool_1', content:[{ type:'text', text:'offline result' }] };
  const encoded = encodeURIComponent(workspace.replaceAll('\\','/'));
  write('.grok/sessions/' + encoded + '/' + sessionId + '/chat_history.jsonl',
    { type:'user', content:prompt('Grok').content }, { type:'assistant', content:[{type:'text',text:'offline response'}] });
  for (const [name,id] of [['omp',sessionId],['pi','older-' + key],['pi','recent-' + key]]) {
    const label = name === 'pi' ? id.split('-')[0] : 'OMP';
    write('.' + name + '/agent/sessions/' + key + '/ts_' + id + '.jsonl',
      { type:'session', version:3, id, cwd:workspace, timestamp:new Date(now).toISOString() },
      ...[prompt(label),answer,result].map((message,i) => ({ type:'message', id:'m' + i, message })));
  }
  const kimi = '.kimi-code/sessions/wd_' + key + '/' + sessionId;
  write(kimi + '/state.json', { title:title('Kimi'), workDir:workspace, createdAt:new Date(now).toISOString() });
  write(kimi + '/agents/main/wire.jsonl', { type:'context.append_message', message:prompt('Kimi') },
    ...[{ type:'content.part', part:{ type:'think', think:'thinking' } },
      { type:'content.part', part:{ type:'text', text:'offline response' } },
      { type:'tool.call', toolCallId:'tool_1', name:'read', args:{ path:'one.js' } },
      { type:'tool.result', toolCallId:'tool_1', result:{ output:'offline result' } }]
      .map(event => ({ type:'context.append_loop_event', event })));

  const oc = '.local/share/opencode';
  const id = 'ses_' + key;
  const legacyId = 'ses_json_' + key;
  for (const target of [id, legacyId]) {
    write(oc + '/storage/session/' + key + '/' + target + '.json',
      { id:target, projectID:key, directory:workspace, title:title('OpenCode JSON'), time:{ created:now } });
  }
  const legacyMsg = 'msg_' + legacyId;
  write(oc + '/storage/message/' + legacyId + '/' + legacyMsg + '.json', { sessionID:legacyId, id:legacyMsg, role:'user' });
  write(oc + '/storage/part/' + legacyMsg + '/prt_1.json', { messageID:legacyMsg, type:'text', text:'JSON sample' });
  database(join(home,oc),'opencode.db',`
    CREATE TABLE IF NOT EXISTS session(id TEXT PRIMARY KEY, directory TEXT, title TEXT, time_created INTEGER, time_updated INTEGER, parent_id TEXT);
    CREATE TABLE IF NOT EXISTS message(id TEXT PRIMARY KEY, session_id TEXT, data TEXT, time_created INTEGER);
    CREATE TABLE IF NOT EXISTS part(id TEXT PRIMARY KEY, session_id TEXT, message_id TEXT, data TEXT, time_created INTEGER);
  `, db => {
    db.prepare('INSERT INTO session VALUES(?,?,?,?,?,NULL)').run(id,workspace,title('OpenCode SQLite'),now,now);
    for (const role of ['user','assistant']) {
      const mid = id + role;
      db.prepare('INSERT INTO message VALUES(?,?,?,?)').run(mid,id,JSON.stringify({ role }),now + Number(role === 'assistant'));
      const parts = role === 'user' ? prompt('SQLite').content : [
        { type:'reasoning', text:'thinking' },{ type:'tool', tool:'read', callID:'tool_1',
          state:{ status:'completed', input:{ path:'one.js' }, output:'offline result' } }];
      parts.forEach((p,i) => db.prepare('INSERT INTO part VALUES(?,?,?,?,?)').run(mid+i,id,mid,JSON.stringify(p),now+i));
    }
  });

  const mm = 'mvs_' + key;
  const dir = '2026/12/17/10-00-00-00-session_' + Buffer.from(mm).toString('base64url');
  write('.minimax/v2/sessions/' + dir + '/manifest.json', { sessionId:mm, createdAtMs:now });
  write('.minimax/v2/sessions/' + dir + '/messages.jsonl',
    ...[prompt('MiniMax'),answer,result].map((message,i) => ({ message_id:'m' + i, message })));
  database(join(home,'.minimax/v2/sqlite'),'runtime-state.sqlite',
    'CREATE TABLE IF NOT EXISTS local_runtime_sessions (session_id TEXT PRIMARY KEY, title TEXT, workspace_dir TEXT, visibility TEXT, history_relative_dir TEXT)',
    db => db.prepare('INSERT INTO local_runtime_sessions VALUES(?,?,?,?,?)').run(mm,title('MiniMax'),workspace,'visible',dir));

  const agy = '12345678-1234-4321-8321-' + key;
  database(join(home,'.gemini/antigravity-cli/conversations'),agy+'.db',`
    CREATE TABLE trajectory_metadata_blob (id INTEGER PRIMARY KEY, data BLOB);
    CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB, metadata BLOB);
  `, db => {
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES(1,?)').run(field(7,pathToFileURL(workspace).href));
    const add = db.prepare('INSERT INTO steps(idx,step_type,status,step_payload) VALUES(?,?,3,?)');
    add.run(0,14,field(19,field(2,title('Antigravity'))));
    add.run(1,15,field(20,Buffer.concat([field(1,'offline response'),field(3,'thinking')])));
  });
  return { GROK_HOME:join(home,'.grok'), KIMI_CODE_HOME:join(home,'.kimi-code'), XDG_DATA_HOME:join(home,'.local/share'),
    MINIMAX_CODE_HOME:join(home,'.minimax'), PI_CODING_AGENT_SESSION_DIR:join(home,'.pi/agent/sessions'),
    OMP_CODING_AGENT_SESSION_DIR:join(home,'.omp/agent/sessions') };
}
