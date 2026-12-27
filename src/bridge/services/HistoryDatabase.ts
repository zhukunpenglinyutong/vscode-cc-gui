import * as fs from 'fs';
import { pipeline } from 'stream/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileVersion, type Json } from './CliHistoryFiles';

export type Query = (sql: string, ...args: string[]) => Json[];
interface Database {
  prepare(sql: string): { all(...args: string[]): Json[] };
  close(): void;
}

export class SQLiteUnavailable extends Error {
  constructor() { super('SQLite unavailable. Use an extension host with node:sqlite to read this history.'); }
}

function engine() {
  try {
    const sqlite: { DatabaseSync?: new (path: string, options: {readOnly: boolean}) => Database } = require('node:sqlite');
    if (typeof sqlite.DatabaseSync === 'function') return sqlite.DatabaseSync;
  } catch { /* Hosts without node:sqlite can still show JSON histories. */ }
  throw new SQLiteUnavailable();
}

export function requireSQLite() { engine(); }

function sources(file: string) {
  return [file, ...(fs.existsSync(file + '-wal') ? [file + '-wal'] : [])];
}

export function databaseVersion(root: string, file: string) {
  return sources(file).map(source => fileVersion(root, source)).join('|');
}

// A read-only connection to a live WAL can still write -shm. Copy both
// sources to a private directory and reject concurrent checkpoints.
export async function readDatabase<T>(root: string, file: string, signal: AbortSignal, read: (query: Query) => T) {
  signal.throwIfAborted();
  const DatabaseSync = engine();
  const before = databaseVersion(root, file);
  const dir = await fs.promises.mkdtemp(join(tmpdir(),'ccgui-history-'));
  const copy = join(dir,'snapshot.db');
  try {
    for (const source of sources(file)) {
      signal.throwIfAborted();
      // Limit the snapshot to the observed size. A WAL may grow or shrink while open.
      const size = (await fs.promises.stat(source)).size;
      if (!size && source !== file) continue;
      const input = fs.createReadStream(source,{end:Math.max(0,size - 1)});
      const output = fs.createWriteStream(copy+source.slice(file.length),{flags:'wx',mode:0o600});
      await pipeline(input,output,{signal});
      if (output.bytesWritten !== size) throw new Error('History changed');
    }
    signal.throwIfAborted();
    if (before !== databaseVersion(root, file)) throw new Error('History changed');
    const db = new DatabaseSync(copy,{readOnly:true});
    try {
      return read((sql,...args) => db.prepare(sql).all(...args));
    } finally {
      db.close();
    }
  } finally {
    await fs.promises.rm(dir,{recursive:true,force:true});
  }
}
