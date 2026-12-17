import { constants, openSync, closeSync, readSync, readFileSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { sep } from 'node:path';
import * as zlib from 'node:zlib';
import { openCache } from './cache.mjs';
import { inspect, discover } from './files.mjs';
import { readDatabase } from './native.mjs';
import { sources, hash, initialState, parseRow } from './parser.mjs';

const maxLine=32*1024*1024;
function signature(fd,end) {
  const sample=Buffer.alloc(Math.min(8192,end));
  const first=Math.min(4096,end), last=sample.length-first;
  if(readSync(fd,sample,0,first,0)!==first || readSync(fd,sample,first,last,end-last)!==last) throw new Error('file_changed');
  return hash(sample);
}

function verify(file,append=false) {
  const {identity,size,modified}=inspect(file.path);
  if (identity!==file.info.identity || !(append && size>file.info.size) &&
      (size!==file.info.size || modified!==file.info.modified)) throw new Error('file_changed');
}

function consume(bytes,ctx,terminated) {
  if (!bytes.length) return true;
  let value;
  try { value=JSON.parse(bytes.toString('utf8')); }
  catch {
    if(terminated) ctx.stats.skipped++;
    if(ctx.file.source==='DSH') throw new Error('invalid_session');
    return terminated;
  }
  ctx.add(value);
  return true;
}

// The caller exclusively owns the descriptor, including on early iterator return.
// A destroyed ReadStream can otherwise close a reused SQLite fd after cancellation.
function* blocks(fd,offset,end) {
  while(offset<end) {
    const block=Buffer.allocUnsafe(Math.min(64*1024,end-offset));
    const size=readSync(fd,block,0,block.length,offset);
    if (!size) throw new Error('file_changed');
    offset+=size;
    yield block.subarray(0,size);
  }
}

async function lines(stream,ctx,offset,checkpoint) {
  let parts=[],length=0,committed=offset;
  for await(const block of stream) {
    ctx.options.signal?.throwIfAborted();
    ctx.stats.bytes+=block.length;
    let start=0;
    while(start<block.length) {
      const nl=block.indexOf(10,start);
      const part=block.subarray(start,nl<0 ? block.length : nl);
      length+=part.length;
      if (length>maxLine) throw new Error('large_record');
      if (nl<0) { parts.push(part); break; }
      consume(parts.length ? Buffer.concat([...parts,part]) : part,ctx,true);
      offset+=length+1;
      start=nl+1;
      parts=[];
      length=0;
      if(checkpoint && offset-committed>=(ctx.options.checkpoint ?? 8*1024*1024) && offset<ctx.file.info.size) {
        checkpoint(offset);
        committed=offset;
      }
    }
  }
  if(length && consume(Buffer.concat(parts),ctx,false)) offset+=length;
  return offset;
}

function canResume(file,prior,fd) {
  return prior && prior.identity===file.info.identity && Number.isSafeInteger(prior.offset)
    && prior.offset>=0 && prior.offset<=file.info.size && (file.info.size>prior.size ||
      !prior.complete && prior.modified===file.info.modified) && signature(fd,prior.offset)===prior.signature;
}

async function readLines(ctx,prior) {
  const {file,cache,options}=ctx;
  const fd=openSync(file.path,constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const resume=canResume(file,prior,fd);
    if(resume) { ctx.state=prior.state; ctx.valid=ctx.resumed=true; }
    if (!resume) cache.remove.run(file.id);
    const start=resume ? prior.offset : 0;
    function save(offset,complete=false) {
      verify(file,true);
      cache.checkpoint(file.id,{...file.info,offset,signature:signature(fd,offset),state:ctx.state,complete});
      if(!complete) {
        cache.begin();
        options.onCommit?.();
        options.signal?.throwIfAborted();
      }
    }
    // All versions share one logical file id. Replacing a DSH version is a
    // single savepoint so an invalid tail cannot discard the last good one.
    const checkpoint=file.source==='DSH' && !resume ? undefined : save;
    const offset=await lines(blocks(fd,start,file.info.size),ctx,start,checkpoint);
    if (file.source==='DSH' && !ctx.valid) throw new Error('invalid_session');
    save(offset,true);
  } finally { closeSync(fd); }
}

async function readWhole(ctx) {
  const {file,cache}=ctx;
  cache.remove.run(file.id);
  if(file.path.endsWith('.db')) await readDatabase(file,row=>cache.add(file,row));
  else {
    const fd=openSync(file.path,constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      if(file.path.endsWith('.zstd')) {
        if(!zlib.createZstdDecompress) throw new Error('zstd_unavailable');
        const input=blocks(fd,0,file.info.size);
        const decoder=zlib.createZstdDecompress();
        await pipeline(input,decoder,async stream=>{ await lines(stream,ctx,0); });
      } else {
        if(file.info.size>maxLine*2) throw new Error('large_document');
        const data=JSON.parse(readFileSync(fd,'utf8'));
        if(file.source==='Gemini') {
          if(!Array.isArray(data?.messages)) throw new Error('invalid_session');
          for(const m of data.messages) ctx.add(m);
        } else ctx.add(data);
      }
    } finally { closeSync(fd); }
  }
  if (file.source==='DSH' && !ctx.valid) throw new Error('invalid_session');
  verify(file);
  cache.checkpoint(file.id,{...file.info,complete:true});
}

function unchanged(file,prior) {
  return prior?.complete && prior.identity===file.info.identity && prior.size===file.info.size &&
    prior.modified===file.info.modified;
}

async function visit(group,prior,cache,stats,options,progress) {
  for(const file of group) {
    if(unchanged(file,prior)) return;
    const subagent=file.path.includes(sep+'subagents'+sep);
    const ctx={file,cache,stats,options,state:initialState(),valid:false,resumed:false,add(m) {
      const row=parseRow(file.source,m,this.state,subagent);
      if(cache.add(file,row)) this.valid=true;
    }};
    stats.parsed++;
    cache.begin();
    try {
      if(file.path.endsWith('.jsonl')) await readLines(ctx,cache.cursor(file.id));
      else await readWhole(ctx);
      return;
    } catch(err) {
      options.signal?.throwIfAborted();
      cache.rollback();
      progress.failed++;
      // A partial append to the winning version should not roll back to an older sibling.
      if(file.source==='DSH' && ctx.resumed) return;
      if(err.message==='zstd_unavailable') progress.reason='zstd';
    }
  }
}

export async function scan(roots,send,options={}) {
  const cache=await openCache(roots);
  if(!cache) return send({phase:'busy'});
  const stats={parsed:0,bytes:0,skipped:0};
  const progress={};
  let last=0;
  function update(phase,force=false) {
    if(force || Date.now()-last>180) { send({phase,sources:progress}); last=Date.now(); }
  }
  try {
    update('find',true);
    const previous=cache.snapshot(send);
    if(previous) send({phase:'cached',updated:previous});
    const work=[];
    for(const source of sources) {
      if(options.source && options.source!==source) continue;
      const p=progress[source]={total:0,done:0,failed:0};
      for(const group of discover(source,roots,p)) {
        const prior=cache.cursor(group[0].id);
        if(!unchanged(group[0],prior)) {
          p.total++;
          work.push({group,prior,p});
        }
        update('find');
      }
    }
    update('read',true);
    for(const {group,prior,p} of work) {
      options.signal?.throwIfAborted();
      await visit(group,prior,cache,stats,options,p);
      p.done++;
      update('read');
    }
    update('save',true);
    const changed=cache.publish();
    const updated=cache.snapshot(changed || !previous ? send : undefined);
    send({phase:Object.values(progress).some(p=>p.failed)?'error':'done',sources:progress,updated});
    return stats;
  } finally { cache.close(); }
}
