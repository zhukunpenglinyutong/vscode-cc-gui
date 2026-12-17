// Metadata only. Follow v0.7 NativeUsage field numbers, skipping large chat BLOBs.
import { database } from './database.mjs';
import { modelName, projectName, num, parseRow, initialState } from './parser.mjs';

function openCode(db,tables,add) {
  const modern=tables.has('session_message');
  const sessions=modern && tables.has('session_v2');
  const sql=modern ? `SELECT m.id, m.time_created, m.type AS role, m.data->>'$.model.id' AS model,
      m.data->'tokens' AS tokens, ${sessions ? 's.directory' : "m.data->>'$.path.cwd'"} AS cwd
    FROM session_message m ${sessions?'LEFT JOIN session_v2 s ON s.id=m.session_id':''}
    WHERE m.type IN ('user','assistant')`
    : `SELECT id,time_created,data->>'role' AS role,data->>'modelID' AS model,
      data->'tokens' AS tokens,data->>'$.path.cwd' AS cwd FROM message`;
  for (const row of db.prepare(sql).iterate()) {
    add(parseRow('OpenCode',{...row,timestamp:row.time_created,tokens:JSON.parse(row.tokens || 'null')},initialState()));
  }
}

function fields(size,bytes) {
  function readNumber(cursor,end) {
    let n=0;
    for(let shift=0;shift<64 && cursor.pos<end;shift+=7) {
      const v=bytes(cursor.pos++,1)[0];
      n+=(v&127)*2**shift;
      if(v<128) return n;
    }
    throw new Error('invalid_varint');
  }
  function message(start,end,chat=false) {
    let index;
    function decode() {
      index=new Map();
      const p={pos:start};
      while(p.pos<end) {
        const tag=readNumber(p,end);
        const wire=tag%8;
        let value=p.pos;
        if (wire===0) readNumber(p,end);
        else if (wire===2) {
          const length=readNumber(p,end);
          value=p.pos;
          p.pos+=length;
        } else if(wire===1 || wire===5) p.pos+=wire===1?8:4;
        else throw new Error('invalid_wire');
        if (p.pos>end || !tag) throw new Error('invalid_field');
        const key=Math.floor(tag/8);
        // Generation field 20 is a repeated map, not a single message.
        if(chat && key===20 && (wire!==2 || message(value,p.pos).field(1).text()!=='last_step_index')) continue;
        if (!index.has(key) || key===20) index.set(key,[value,p.pos]);
      }
    }
    return {
      field(key,chat=false) {
        if (!index) decode();
        const pair=index.get(key);
        return pair ? message(...pair,chat) : message(end,end);
      },
      number(key) { return this.field(key).value(); },
      value:()=>start===end ? 0 : num(readNumber({pos:start},end)),
      text:()=>end===start || end-start>256 ? '' : Buffer.from(bytes(start,end-start)).toString('utf8'),
    };
  }
  return message(0,size);
}
const proto=blob=>fields(blob.length,(i,n)=>blob.subarray(i,i+n));
function generation(db) {
  const chunk=db.prepare('SELECT substr(data,?,1048576) AS part FROM gen_metadata WHERE idx=?');
  return ({idx,size})=>{
    let start=0, buffer=[];
    return fields(size,(i,n)=>{
      if (i<start || i+n>start+buffer.length) {
        start=i;
        buffer=chunk.get(i+1,idx).part;
        if (buffer.length<n) throw new Error('short_window');
      }
      return buffer.subarray(i-start,i-start+n);
    }).field(1,true);
  };
}
function tokens(stats) {
  const think=stats.number(9);
  return [stats.number(2),Math.max(stats.number(3)-think,stats.number(10)),stats.number(5),stats.number(4),think];
}
const stepTime=m=>m.field(1).number(1) || m.field(32).number(1);

function antigravity(db,tables,key,add) {
  let project='';
  if(tables.has('trajectory_metadata_blob')) {
    const data=db.prepare('SELECT data FROM trajectory_metadata_blob WHERE length(data)<=1048576 LIMIT 1').get()?.data;
    const uri=data && proto(data).field(1).field(1).text();
    if(uri?.startsWith('file:')) project=projectName(decodeURIComponent(new URL(uri).pathname));
  }
  const columns=new Set(Array.from(db.prepare('PRAGMA table_info(steps)').iterate(),r=>r.name));
  const steps=columns.has('metadata'), generations=tables.has('gen_metadata');
  if(!steps && !generations) throw new Error('unsupported_schema');
  if(steps) {
    const type=columns.has('step_type')?'step_type':'NULL';
    for(const row of db.prepare(`SELECT idx,metadata,${type} AS role FROM steps WHERE length(metadata)<=8388608`).iterate()) {
      const chat=['14','user'].includes(String(row.role));
      if(!chat && generations) continue;
      const m=proto(row.metadata);
      const t=chat ? [0,0,0,0,0] : tokens(m.field(9));
      add({id:key+':step:'+row.idx,time:stepTime(m)*1000,model:'',project,tokens:t,chat,known:chat || t[4]>0});
    }
  }
  if(!generations) return;
  const fallback=steps && db.prepare('SELECT metadata FROM steps WHERE idx=? AND length(metadata)<=8388608');
  const read=generation(db);
  for(const row of db.prepare('SELECT idx,length(data) AS size FROM gen_metadata').iterate()) {
    const m=read(row), stats=m.field(4);
    let time=m.field(9).field(4).number(1);
    if (!time && fallback) {
      const pair=m.field(20);
      const idx=pair.field(1).text()==='last_step_index' ? Number(pair.field(2).text())+1 : row.idx;
      const data=fallback.get(idx)?.metadata;
      if(data) time=stepTime(proto(data));
    }
    const t=tokens(stats);
    add({id:stats.field(11).text() || key+':'+row.idx,time:time*1000,model:modelName(m.field(19).text()),
      project,tokens:t,chat:false,known:t[4]>0 || stats.number(10)>0});
  }
}

export async function readDatabase(file,add) {
  const db=await database(file.path,true);
  try {
    const tables=new Set(Array.from(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").iterate(),r=>r.name));
    if(file.source==='OpenCode') openCode(db,tables,add);
    else antigravity(db,tables,file.id,add);
  } finally { db.close(); }
}
