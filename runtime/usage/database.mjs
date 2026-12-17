import { pathToFileURL } from 'node:url';
import { lstatSync, readFileSync, writeFileSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const native = await import('node:sqlite').catch(()=>null);
export function regular(path,exclusive=false) {
  const info=lstatSync(path,{throwIfNoEntry:false});
  if (info && (!info.isFile() || exclusive && info.nlink!==1)) throw new Error('unsafe_file');
  return info;
}

// Node 20 lacks node:sqlite. Reuse the bridge's WASM engine on closed files only.
// A WASM cache commit replaces the entire private snapshot, never the source.
async function wasm(path,readonly) {
  const init=(await import('../../ai-bridge/node_modules/sql.js/dist/sql-wasm.js')).default;
  const SQL=await init();
  const info=regular(path,!readonly);
  if (info && info.size>128*1024*1024 || readonly && !info) throw new Error('requires_native_sqlite');
  const db=new SQL.Database(info ? readFileSync(path) : undefined);
  const statements=new Map();
  function query(sql,params) {
    if (!statements.has(sql)) statements.set(sql,db.prepare(sql));
    const s=statements.get(sql);
    s.reset();
    s.bind(params);
    return s;
  }
  return {
    exec:sql=>db.exec(sql),
    prepare:sql=>({
      get(...params) {
        const s=query(sql,params);
        try { if(s.step()) return s.getAsObject(); } finally { s.reset(); }
      },
      *iterate(...params) {
        const s=query(sql,params);
        try { while(s.step()) yield s.getAsObject(); } finally { s.reset(); }
      },
      run(...params) { query(sql,params).run(); },
    }),
    flush() {
      const temp=path+'.'+randomUUID();
      try {
        statements.clear();
        writeFileSync(temp,db.export(),{flag:'wx',mode:0o600});
        renameSync(temp,path);
        db.exec('PRAGMA trusted_schema=OFF');
      } finally { rmSync(temp,{force:true}); }
    },
    close:()=>db.close(),
  };
}

export async function database(path,readonly=false) {
  regular(path,!readonly);
  const wal=regular(path+'-wal',!readonly);
  regular(path+'-shm',!readonly);
  const journal=regular(path+'-journal',!readonly);
  // SQLite can modify -shm even on a read-only connection. Never publish a
  // snapshot which ignores pending WAL records, or copy a user's DB to disk.
  if (readonly && (wal?.size || journal?.size)) throw new Error('database_busy');
  const uri=pathToFileURL(path).href+'?mode=ro&immutable=1';
  const db=native ? new native.DatabaseSync(readonly ? uri : path,{readOnly:readonly}) : await wasm(path,readonly);
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=100');
    if (readonly) db.exec('PRAGMA query_only=ON');
    return db;
  } catch (err) { db.close(); throw err; }
}
