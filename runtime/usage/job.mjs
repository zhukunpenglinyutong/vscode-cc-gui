import { isAbsolute } from 'node:path';
import { scan } from './scan.mjs';
import { sources } from './parser.mjs';

process.umask(0o077);
process.once('disconnect',()=>process.exit());
process.once('message',async input=>{
  const roots=input?.roots;
  try {
    const absolute = value => typeof value === 'string' && isAbsolute(value);
    if(!absolute(roots?.cache) ||
      !['claude','codex','gemini','opencode','dsh'].every(k=>roots[k] === null || absolute(roots[k]))
      || input.source!==undefined && !sources.includes(input.source)) throw new Error('invalid_scan');
    await scan(roots,update=>process.send(update),{source:input.source});
  } catch {
    if(process.connected) process.send({phase:'failed'});
  } finally {
    if(process.connected) process.disconnect();
  }
});
