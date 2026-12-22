import { linkSync, mkdirSync, lstatSync, readFileSync, rmSync, writeFileSync, renameSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { database, regular } from './database.mjs';
import { cost, hash } from './parser.mjs';

function directory(path) {
  mkdirSync(path,{recursive:true,mode:0o700});
  if (!lstatSync(path).isDirectory()) throw new Error('unsafe_cache');
}

// Link a populated file so an interrupted scan can never leave an ownerless lock.
function acquire(dir) {
  const lock=join(dir,'writer');
  const owner=process.pid+'-'+randomUUID();
  const ticket=join(dir,owner);
  writeFileSync(ticket,owner,{mode:0o600,flag:'wx'});
  try {
    if(regular(lock)) {
      const prior=readFileSync(lock,'utf8');
      if(!/^[1-9]\d*-[-a-f0-9]{36}$/.test(prior)) throw new Error('invalid_lock');
      try { process.kill(Number(prior.split('-')[0]),0); return; }
      catch(e) { if (e.code!=='ESRCH') return; }
      // Serialize reclamation for this exact dead owner.
      const stale=join(dir,'stale-'+prior);
      linkSync(ticket,stale);
      try {
        if(readFileSync(lock,'utf8')!==prior) return;
        rmSync(lock);
      } finally { rmSync(stale); }
    }
    linkSync(ticket,lock);
    return ()=>{ if(readFileSync(lock,'utf8')===owner) rmSync(lock); };
  } catch(e) {
    if(e.code!=='EEXIST') throw e;
  } finally { rmSync(ticket); }
}

const schema=`
  CREATE TABLE IF NOT EXISTS files(file TEXT PRIMARY KEY, cursor TEXT);
  CREATE TABLE IF NOT EXISTS events(
    file TEXT, identity TEXT, source TEXT, hour TEXT, model TEXT, project TEXT,
    input INTEGER, output INTEGER, hits INTEGER, writes INTEGER, thinking INTEGER,
    usd REAL, chats INTEGER, known INTEGER, priority INTEGER, PRIMARY KEY(file,identity)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS dedup ON events(identity);
  CREATE TABLE IF NOT EXISTS snapshot(batch TEXT);
  CREATE TABLE IF NOT EXISTS status(updated INTEGER, dirty INTEGER);
  INSERT INTO status SELECT 0,0 WHERE NOT EXISTS(SELECT 1 FROM status);`;
const upsert=`INSERT INTO events VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(file,identity) DO UPDATE SET
  model=excluded.model,input=excluded.input,output=excluded.output,hits=excluded.hits,writes=excluded.writes,
  thinking=excluded.thinking,usd=excluded.usd,known=excluded.known
  WHERE excluded.input+excluded.output+excluded.hits+excluded.writes+excluded.thinking>=input+output+hits+writes+thinking`;
// Prefer the most complete copy, then native metadata over legacy JSON on ties.
const report=`SELECT source,hour,model,project,sum(input) AS i,sum(output) AS o,sum(hits+writes) AS c,
  sum(thinking) AS t,CASE WHEN count(usd)=count(*) THEN sum(usd) END AS price,sum(chats) AS n,min(known) AS k
  FROM (SELECT *,max((input+output+hits+writes+thinking)*2+priority) FROM events GROUP BY identity)
  GROUP BY source,hour,model,project,usd IS NULL ORDER BY hour`;

export async function openCache(roots) {
  const {cache,claude,codex,gemini,dsh,opencode}=roots;
  directory(cache);
  const dir=join(cache,hash(JSON.stringify([claude,codex,gemini,dsh,opencode,Intl.DateTimeFormat().resolvedOptions().timeZone])));
  directory(dir);
  const release=acquire(dir);
  if (!release) return;
  // Stored events and snapshots include costs. Rebuild at the v0.7.2 rates and keep the old file for rollback.
  const path=join(dir,'usage-v3.db');
  let db;
  try {
    try {
      db=await database(path);
      db.exec(schema);
    } catch(e) {
      if (![11,26].includes(e.errcode)) throw e;
      db?.close();
      db=undefined;
      const quarantine=path+'.'+randomUUID();
      for(const suffix of ['','-wal','-shm','-journal']) {
        if (regular(path+suffix,true)) renameSync(path+suffix,quarantine+suffix);
      }
      db=await database(path);
      db.exec(schema);
    }
    return new Cache(db,release);
  } catch(e) { db?.close(); release(); throw e; }
}

class Cache {
  constructor(db,release) {
    this.db=db;
    this.release=release;
    this.put=db.prepare(upsert);
    this.prior=db.prepare('SELECT cursor FROM files WHERE file=?');
    this.save=db.prepare('INSERT OR REPLACE INTO files VALUES(?,?)');
    this.remove=db.prepare('DELETE FROM events WHERE file=?');
    this.pending=0;
    db.exec('BEGIN');
  }
  close() {
    try { this.db.close(); } finally { this.release(); }
  }
  cursor(id) {
    const raw=this.prior.get(id)?.cursor;
    if(raw) return JSON.parse(raw);
  }
  begin() {
    this.db.exec('SAVEPOINT part');
  }
  rollback() { this.db.exec('ROLLBACK TO part; RELEASE part'); }
  add(file,row) {
    if(!row || !Number.isSafeInteger(row.time) || row.time<1577836800000 || row.time>Date.now()+86400000) return;
    const {model,project,tokens,chat,known}=row;
    if(!chat && !tokens.some(Boolean)) return;
    const date=new Date(row.time);
    const hour=new Date(row.time-date.getTimezoneOffset()*60000).toISOString().slice(0,13);
    this.put.run(file.id,hash(file.source+':'+chat+':'+row.id),file.source,hour,model,project,...tokens,
      cost(model,tokens,date.getUTCHours()),Number(chat),Number(known),Number(file.path.endsWith('.db')));
    return true;
  }
  checkpoint(id,cursor) {
    this.save.run(id,JSON.stringify(cursor));
    this.db.exec('UPDATE status SET dirty=1; RELEASE part');
    if(++this.pending>=64 || !cursor.complete) this.commit();
  }
  commit() {
    this.db.exec('COMMIT');
    this.db.flush?.();
    this.db.exec('BEGIN');
    this.pending=0;
  }
  publish() {
    const {dirty}=this.db.prepare('SELECT dirty FROM status').get();
    if(dirty) {
      this.db.exec('DELETE FROM snapshot');
      const insert=this.db.prepare('INSERT INTO snapshot VALUES(?)');
      let batch=[];
      for(const r of this.db.prepare(report).iterate()) {
        batch.push([r.source,r.hour,r.model,r.project,r.i,r.o,r.c,r.t,r.price,r.n,r.k]);
        if(batch.length===256) { insert.run(JSON.stringify(batch)); batch=[]; }
      }
      if(batch.length) insert.run(JSON.stringify(batch));
    }
    this.db.prepare('UPDATE status SET updated=?,dirty=0').run(Date.now());
    this.commit();
    return dirty;
  }
  snapshot(send) {
    const {updated}=this.db.prepare('SELECT updated FROM status').get();
    if(updated && send) {
      let empty=true;
      for(const {batch} of this.db.prepare('SELECT batch FROM snapshot').iterate()) {
        send({phase:'batch',batch:JSON.parse(batch)});
        empty=false;
      }
      if(empty) send({phase:'batch',batch:[]});
    }
    return updated;
  }
}
