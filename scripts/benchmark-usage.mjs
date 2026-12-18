// Run with the same isolated environment as scripts/check.mjs. Inputs are synthetic.
import { mkdtempSync, mkdirSync, rmSync, appendFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { scan } from '../runtime/usage/scan.mjs';

const root = mkdtempSync(join(tmpdir(),'usage-benchmark-'));
const roots = Object.fromEntries(['cache','claude','codex','opencode','gemini','dsh'].map(k=>[k,join(root,k)]));
const log = join(roots.claude,'projects/sample/main.jsonl');
const timestamp = new Date().toISOString();
const row = id => JSON.stringify({type:'assistant',timestamp,message:{
  model:'claude-sonnet-4-6',id:String(id),content:'x'.repeat(540),usage:{input_tokens:100,output_tokens:20},
}})+'\n';

async function measure(label,expected) {
  let tokens=0, cached=0, refreshed=false;
  const start=performance.now();
  const stats=await scan(roots,update=>{
    if(update.phase==='cached') { cached=tokens; tokens=0; }
    if(update.phase==='batch') {
      refreshed=true;
      for(const entry of update.batch) tokens+=entry[4]+entry[5];
    }
    if(update.phase==='cached') refreshed=false;
    assert.ok(!['busy','error','failed'].includes(update.phase));
  });
  if (!refreshed) tokens=cached;
  assert.equal(tokens,expected*120);
  console.log(label,{...stats,tokens,ms:Math.round(performance.now()-start),maxRSSKiB:process.resourceUsage().maxRSS});
  return stats;
}
try {
  mkdirSync(join(log,'..'),{recursive:true});
  for(let i=0;i<100;i++) appendFileSync(log,Array.from({length:1000},(_,j)=>row(i*1000+j)).join(''));
  const size=statSync(log).size;
  assert.equal((await measure('initial',100000)).bytes,size);
  assert.equal((await measure('cached',100000)).bytes,0);
  appendFileSync(log,row(100000));
  assert.equal((await measure('append',100001)).bytes,statSync(log).size-size);
} finally {
  rmSync(root,{recursive:true,force:true});
}
