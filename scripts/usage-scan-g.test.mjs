import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync } from 'node:zlib';
import { scan } from '../runtime/usage/scan.mjs';
import { modelName, cost } from '../runtime/usage/parser.mjs';

const timestamp = '2026-02-02T10:10:10Z';
const line = row => JSON.stringify({timestamp, ...row}) + '\n';
const assistant = (id, input, output, model='claude-sonnet-4-6') => line({type:'assistant', message:{id, model,
  content:'never-cache-this', usage:{input_tokens:input, output_tokens:output}}});
const one = assistant('private-message',100,20);
const two = assistant('second',30,5);
const dsh = (id,inputTokens) => line({type:'assistant/message', data:{message:{id},
  usage:{inputTokens,outputTokens:5,cacheReadTokens:2,cacheWriteTokens:3,reasoningTokens:4}}});
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'usage-g-'));
  t.after(() => rmSync(root,{force:true,recursive:true}));
  const roots = Object.fromEntries(['codex','claude','gemini','dsh','opencode','cache'].map(k => [k,join(root,k)]));
  function file(name, data='') {
    const path=join(root,name);
    mkdirSync(dirname(path),{recursive:true});
    writeFileSync(path,data);
    return path;
  }
  async function run(options={}) {
    const updates=[];
    const stats = await scan(roots, update => updates.push(structuredClone(update)),options);
    const result = updates.at(-1);
    const start = updates.findLastIndex(v=>v.phase==='cached' && !v.batch);
    const latest = updates.slice(start+1);
    const rows = (latest.some(v=>v.batch) ? latest : updates).flatMap(v=>v.batch || []);
    const counts = source => rows.filter(r=>r[0]===source).reduce((s,r)=>s.map((v,i)=>v+r[[4,5,6,7,9][i]]),[0,0,0,0,0]);
    return {...stats,rows,counts,result,updates};
  }
  return {file,roots,run};
}

test('130/25 survives duplicate, interrupted commit, byte append, partial UTF-8, archive, cleanup and profile change',async t=>{
  const {file,roots,run} = fixture(t);
  const log = file('claude/projects/private-dir/main.jsonl',one+one+two);
  const abort = new AbortController();
  await assert.rejects(run({signal:abort.signal,checkpoint:one.length,onCommit:()=>abort.abort()}),{name:'AbortError'});
  const resumed=await run();
  assert.ok(resumed.bytes < Buffer.byteLength(one+one+two));
  assert.deepEqual(resumed.counts('Claude'),[130,25,0,0,0]);
  assert.equal((await run()).parsed,0);
  const archive=file('claude/projects/fork/archive.jsonl');
  copyFileSync(log,archive);
  const extra = Buffer.from(assistant('三',3,7,'mystery'));
  appendFileSync(log,extra.subarray(0,extra.indexOf('三')+1));
  assert.deepEqual((await run()).counts('Claude'),[130,25,0,0,0]);
  appendFileSync(log,extra.subarray(extra.indexOf('三')+1));
  const updated=await run();
  assert.deepEqual(updated.counts('Claude'),[133,32,0,0,0]);
  assert.ok(updated.rows.some(r=>r[8]===null));
  rmSync(log);
  writeFileSync(archive,one);
  assert.deepEqual((await run()).counts('Claude'),[133,32,0,0,0]);
  for (const name of readdirSync(roots.cache,{recursive:true}).filter(n=>n.endsWith('.db'))) {
    assert.doesNotMatch(readFileSync(join(roots.cache,name),'latin1'),/private-message|never-cache-this|private-dir|main.jsonl/);
  }
  roots.claude += '-other';
  assert.deepEqual((await run()).counts('Claude'),[0,0,0,0,0]);
});

test('text turns, split cache rates, subagents, replacement and unrelated links',async t=>{
  const {file,run}=fixture(t);
  const turn=line({type:'user',uuid:'u',message:{content:[{type:'text'}]}});
  const main=file('claude/projects/p/main.jsonl',turn+turn+line({type:'user',message:{content:[{type:'tool_result'}]}})+one);
  file('claude/projects/p/main/subagents/sub.jsonl',turn.replace('"u"','"sub"')+line({type:'assistant',message:{id:'sub',
    model:'claude-sonnet-4-6',usage:{input_tokens:10,output_tokens:8,cache_read_input_tokens:2,cache_creation_input_tokens:4,
      output_tokens_details:{thinking_tokens:3}}}}));
  if(process.platform!=='win32') symlinkSync(file('outside',two),join(dirname(main),'link.jsonl'));
  const result=await run();
  assert.deepEqual(result.counts('Claude'),[110,25,6,3,1]);
  assert.ok(Math.abs(result.rows.reduce((n,r)=>n+r[8],0)-765.6e-6)<1e-10);
  writeFileSync(main,two);
  assert.deepEqual((await run()).counts('Claude'),[40,10,6,3,0]);
});

test('Codex snapshots, archive, Gemini reset, targeted retry, Zstd replacement and transcript',async t=>{
  const {file,run}=fixture(t);
  const codex=n=>line({type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{
    input_tokens:n,cached_input_tokens:20,cache_write_input_tokens:30,output_tokens:9}}}});
  const content=line({type:'session_meta',payload:{id:'s',base_instructions:{provenance:{model:'gpt-5.4'}}}})+codex(100)+codex(100)+codex(120);
  file('codex/sessions/2026/02/02/rollout-1.jsonl',content);
  file('codex/archived_sessions/rollout-2.jsonl',content);
  file('gemini/tmp/p/chats/session-a.json',JSON.stringify({messages:[8,10,0,4].map((input,id)=>({timestamp,id:String(id),tokens:{input}}))}));
  file('gemini/antigravity/brain/s/.system_generated/logs/transcript.jsonl',line({type:'PLANNER_RESPONSE',usage:{input_tokens:10,output_tokens:20}}));
  file('dsh/sessions/p/s/session.v1.jsonl',dsh('old',10));
  const next=file('dsh/sessions/p/s/session.v2.jsonl.zstd','bad');
  const first=await run();
  assert.equal(first.result.phase,'error');
  assert.equal(first.result.sources.DSH.failed,1);
  assert.deepEqual(first.counts('Gemini'),[14,0,0,0,0]);
  assert.deepEqual(first.counts('Codex'),[70,9,50,0,0]);
  assert.deepEqual(first.counts('Antigravity'),[10,20,0,0,0]);
  assert.deepEqual(first.counts('DSH'),[10,5,5,4,0]);
  writeFileSync(next,zstdCompressSync(dsh('new',20)+dsh('new',20)));
  const second=await run({source:'DSH'});
  assert.equal(second.result.phase,'done');
  assert.deepEqual(second.counts('DSH'),[20,5,5,4,0]);
  assert.deepEqual(second.counts('Codex'),first.counts('Codex'));
  assert.equal((await run()).parsed,0);
});

test('OpenCode old and v2 SQLite + JSON dedup, Antigravity large generation and step fallback, no sidecars',async t=>{
  const {file,run}=fixture(t);
  const dir='gemini/antigravity/conversations/';
  const step="x'0A0608808BD2BB064A0410051807'";
  for(const [name,gen] of [['a',true],['b',false]]) {
    const db=new DatabaseSync(file(dir+name+'.db'));
    db.exec('CREATE TABLE steps(idx INTEGER,metadata BLOB); INSERT INTO steps VALUES (1,'+step+')');
    if(gen) db.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); INSERT INTO gen_metadata VALUES (1,CAST(x'0A9B80C004128080C004'||zeroblob(9*1024*1024)||x'220A100518072802480350044A08220608808BD2BB06' AS BLOB))");
    db.close();
  }
  const msg={id:'abc',role:'assistant',time:{created:1770000000000},tokens:{input:1,output:2,reasoning:3,cache:{read:4,write:5}}};
  file('opencode/storage/message/s/msg_1.json',JSON.stringify(msg));
  assert.deepEqual((await run()).counts('OpenCode'),[1,2,9,3,0]);
  const path=file('opencode/opencode.db');
  const db=new DatabaseSync(path);
  db.exec('CREATE TABLE message(id TEXT,time_created INTEGER,data TEXT)');
  db.prepare('INSERT INTO message VALUES(?,?,?)').run('abc',msg.time.created,JSON.stringify(msg));
  db.close();
  const before=readFileSync(path);
  const old=await run();
  assert.deepEqual(old.counts('OpenCode'),[1,2,9,3,0]);
  assert.deepEqual(old.counts('Antigravity'),[10,11,2,3,0]);
  assert.deepEqual(readFileSync(path),before);
  const newer=new DatabaseSync(path);
  newer.exec("CREATE TABLE session_v2(id TEXT,directory TEXT); INSERT INTO session_v2 VALUES('s','/private/sample'); CREATE TABLE session_message(id TEXT,session_id TEXT,time_created INTEGER,type TEXT,data TEXT)");
  newer.prepare('INSERT INTO session_message VALUES(?,?,?,?,?)').run('abc','s',msg.time.created,'assistant',JSON.stringify({...msg,model:{id:'gpt-5.4'}}));
  newer.close();
  const result=await run();
  assert.equal(result.result.phase,'done');
  assert.ok(result.rows.some(r=>r[2]==='gpt-5.4' && r[3]==='sample'));
  assert.equal((await run()).parsed,0);
  assert.deepEqual(readdirSync(dirname(path)).sort(),['opencode.db','storage']);
});

test('normalizes vendor, effort and context prices, rejects unsafe labels and missing prices',()=>{
  assert.equal(modelName('us.anthropic.claude-sonnet-4-5-20250929-v1:0'),'claude-sonnet-4-5-20250929');
  assert.equal(modelName('gpt-5.4-xhigh'),'gpt-5.4');
  assert.equal(modelName('claude-secret'),'');
  assert.equal(cost('gpt-6.3-astra',[1e6,5e5,0,0,5e5],2),76);
  assert.equal(cost('deepseek-v4-pro',[1e6,0,0,0,0],5),.66);
  assert.equal(cost('gpt-5.4',[1,0,0,1,0],2),null);
});

test('Claude 5.6 prices rebuild from logs, leaving the previous usage database available for rollback', async t=>{
  const {file,run,roots}=fixture(t);
  file('claude/projects/p/main.jsonl',assistant('opus',100000,10000,'claude-opus-5-6[1m]'));
  await run();
  const dir=join(roots.cache,readdirSync(roots.cache)[0]);
  const previous=join(dir,'usage-v1.db');
  // A valid previous cache with a matching cursor must not suppress the new scan.
  renameSync(join(dir,readdirSync(dir).find(name=>name.endsWith('.db'))),previous);
  const before=readFileSync(previous);
  const result=await run();
  assert.equal(result.result.phase,'done');
  assert.equal(result.parsed,1);
  assert.ok(readFileSync(previous).equals(before));
  assert.equal(result.rows[0][8],.6);
  assert.equal((await run()).parsed,0);
});

test('one writer per profile, changed log rollback, superseding DB and recovery from cache corruption',async t=>{
  const {file,run,roots}=fixture(t);
  const log=file('claude/projects/p/main.jsonl',one+two);
  let blocked;
  const interrupted=await run({checkpoint:10,onCommit(){
    blocked=run();
    writeFileSync(log,two);
  }});
  assert.equal((await blocked).result.phase,'busy');
  assert.equal(interrupted.result.phase,'error');
  assert.deepEqual((await run()).counts('Claude'),[30,5,0,0,0]);
  file('gemini/antigravity/brain/s/.system_generated/logs/transcript.jsonl',line({type:'PLANNER_RESPONSE',usage:{input_tokens:10}}));
  assert.equal((await run()).counts('Antigravity')[0],10);
  const db=new DatabaseSync(file('gemini/antigravity/conversations/s.db'));
  db.exec("CREATE TABLE gen_metadata(idx INTEGER,data BLOB); INSERT INTO gen_metadata VALUES(1,x'0A16220A100518072802480350044A08220608808BD2BB06')");
  db.close();
  assert.equal((await run()).counts('Antigravity')[0],5);
  const cache=join(roots.cache,readdirSync(roots.cache)[0],'usage-v3.db');
  writeFileSync(cache,'corrupted');
  const rebuilt=await run();
  assert.equal(rebuilt.result.phase,'done');
  assert.equal(rebuilt.counts('Claude')[0],30);
  assert.equal(readFileSync(log,'utf8'),two);
});

test('linked input is read-only and linked cache databases and sidecars cannot modify unrelated files', async t=>{
  const {file,run,roots}=fixture(t);
  const original=file('source.jsonl',one);
  const alias=file('claude/projects/p/main.jsonl');
  rmSync(alias);
  linkSync(original,alias);
  assert.equal((await run()).counts('Claude')[0],100);
  assert.equal(readFileSync(original,'utf8'),one);
  const path=join(roots.cache,readdirSync(roots.cache)[0],'usage-v3.db');
  const foreign=file('foreign.db');
  const db=new DatabaseSync(foreign);
  db.exec('CREATE TABLE private_data(v INTEGER)');
  db.close();
  const expected=readFileSync(foreign);
  for(const suffix of ['-wal','-shm','-journal','']) {
    if(!suffix) rmSync(path);
    linkSync(foreign,path+suffix);
    await assert.rejects(run(),/unsafe_file/);
    assert.deepEqual(readFileSync(foreign),expected);
    rmSync(path+suffix);
  }
});

test('truncated or unrecognized DSH replacements do not publish partial checkpoints over the last good version',async t=>{
  const {file,run}=fixture(t);
  file('dsh/sessions/project/s/session.v1.jsonl',dsh('v1',11));
  assert.equal((await run()).counts('DSH')[0],11);
  const next='dsh/sessions/project/s/session.v2.jsonl';
  const first=dsh('new',23);
  for(const invalid of [line({type:'session',id:'s'})+'{\n',line({type:'unknown'}),first+'{',first+'{\n'+dsh('other',42)]) {
    file(next,invalid);
    const result=await run({checkpoint:1});
    assert.equal(result.result.phase,'error');
    assert.equal(result.counts('DSH')[0],11);
  }
  const newest=file(next,first);
  assert.equal((await run()).counts('DSH')[0],23);
  const appended=dsh('increment',17);
  appendFileSync(newest,appended);
  const delta=await run();
  assert.equal(delta.counts('DSH')[0],40);
  assert.equal(delta.bytes,Buffer.byteLength(appended));
  const final=dsh('last',15);
  appendFileSync(newest,final.slice(0,-5));
  const partial=await run();
  assert.equal(partial.result.phase,'error');
  assert.equal(partial.counts('DSH')[0],40);
  appendFileSync(newest,final.slice(-5));
  assert.equal((await run()).counts('DSH')[0],55);
});

test('Claude usage falls back to top-level counts and accepts bounded integer strings only',async t=>{
  const {file,run}=fixture(t);
  const row=(id,usage)=>line({type:'assistant',message:{id,usage:{}},usage});
  file('claude/projects/p/main.jsonl',row('a',{input_tokens:77,output_tokens:'23'})
    +row('b',{input_tokens:'66',output_tokens:'1e10',cache_read_input_tokens:'5.2'})
    +row('c',{input_tokens:'1000000000000',output_tokens:-7}));
  file('gemini/tmp/p/chats/session-a.json',JSON.stringify({messages:['9','0','9'].map((input,i)=>
    ({timestamp,id:String(i),tokens:{input}}))}));
  const scanned=await run();
  assert.deepEqual(scanned.counts('Claude'),[143,23,0,0,0]);
  assert.equal(scanned.counts('Gemini')[0],18);
});

test('Antigravity uses last_step_index even when followed by another metadata pair',async t=>{
  const {file,run}=fixture(t);
  const db=new DatabaseSync(file('gemini/antigravity-cli/conversations/step.db'));
  // v0.7 UsageScanTest step index fixture plus a second field 20 containing x=y.
  db.exec("CREATE TABLE steps(idx INTEGER,metadata BLOB); INSERT INTO steps VALUES(4,x'0A0608808BD2BB06')");
  db.exec("CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); INSERT INTO gen_metadata VALUES(1,"
    +"x'0A2C220A10051807280248035004A201140A0F6C6173745F737465705F696E646578120133A201060A0178120179')");
  db.close();
  assert.deepEqual((await run()).counts('Antigravity'),[5,4,2,3,0]);
});

test('an active SQLite WAL must not change source bytes or shared memory; closed sources can be retried',async t=>{
  const {file,run}=fixture(t);
  const path=file('opencode/opencode.db');
  const db=new DatabaseSync(path);
  const read=()=>['','-wal','-shm'].map(s=>readFileSync(path+s));
  try {
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE message(id TEXT,time_created INTEGER,data TEXT)');
    db.prepare('INSERT INTO message VALUES(?,?,?)').run('abc',1770000000000,
      JSON.stringify({role:'assistant',tokens:{input:12}}));
    const before=read();
    assert.equal((await run()).result.phase,'error');
    assert.deepEqual(read(),before);
  } finally { db.close(); }
  const res=await run({source:'OpenCode'});
  assert.equal(res.result.phase,'done');
  assert.equal(res.counts('OpenCode')[0],12);
});

test('cancelling a multi-buffer scan cannot close a descriptor reused by the next cache transaction',async t=>{
  const {file,run}=fixture(t);
  const log=file('claude/projects/p/large.jsonl');
  for(let start=0;start<30000;start+=1000) {
    const chunk=Array.from({length:1000},(_,i)=>assistant(String(start+i),1,0)).join('');
    appendFileSync(log,chunk);
  }
  const abort=new AbortController();
  await assert.rejects(run({signal:abort.signal,checkpoint:1024*1024,onCommit:()=>abort.abort()}),{name:'AbortError'});
  const resumed=await run();
  assert.equal(resumed.result.phase,'done');
  assert.deepEqual(resumed.counts('Claude'),[30000,0,0,0,0]);
  assert.equal((await run()).parsed,0);
});
