import { lstatSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { hash } from './parser.mjs';
import { regular } from './database.mjs';

export function inspect(path) {
  const stat=regular(path);
  if (!stat) throw new Error('missing_file');
  const wal=path.endsWith('.db') && regular(path+'-wal');
  return {identity:hash(path+':'+stat.dev+':'+stat.ino+':'+stat.birthtimeMs),size:stat.size,
    modified:[stat.mtimeMs,stat.ctimeMs,wal?.size,wal?.mtimeMs].join(':')};
}

// Only descend through the known layouts. A logical key lets a newer artifact replace
// its predecessor in one transaction, even if its filename and encoding changed.
export function discover(source,roots,progress) {
  const groups=new Map();
  const root = source === 'Antigravity' ? 'gemini' : source.toLowerCase();
  if (roots[root] === null) {
    progress.failed++;
    return groups.values();
  }
  function walk(path,parts,logical) {
    try {
      const stat=lstatSync(path,{throwIfNoEntry:false});
      if (!stat || stat.isSymbolicLink()) return;
      if (!parts.length) {
        if (!stat.isFile()) throw new Error('unexpected_directory');
        const id=hash(source+':'+(logical?.(path) || path));
        const group=groups.get(id) || [];
        group.push({source,id,path,info:inspect(path),mtime:stat.mtimeMs});
        groups.set(id,group);
        return;
      }
      if (!stat.isDirectory() && parts[0]==='subagents') return;
      if (!stat.isDirectory()) throw new Error('unexpected_file');
      const [part,...tail]=parts;
      if(typeof part==='string') walk(join(path,part),tail,logical);
      else for (const name of readdirSync(path)) {
        if(part.test(name)) walk(join(path,name),tail,logical);
      }
    } catch { progress.failed++; }
  }
  const any=/./;
  switch(source) {
    case 'Codex':
      for (const root of ['sessions','archived_sessions']) {
        const rollout=/^rollout-.+\.jsonl$/;
        walk(roots.codex,[root,rollout]);
        walk(roots.codex,[root,/^\d{4}$/,/^\d\d$/,/^\d\d$/,rollout]);
      }
      break;
    case 'Claude':
      walk(roots.claude,['projects',any,/\.jsonl$/]);
      walk(roots.claude,['projects',any,/^(?!.*\.jsonl$).+$/,'subagents',/\.jsonl$/]);
      break;
    case 'Gemini': walk(roots.gemini,['tmp',any,'chats',/^session-.+\.jsonl?$/]); break;
    case 'OpenCode':
      walk(roots.opencode,['opencode.db']);
      walk(roots.opencode,['storage','message',any,/^msg_.+\.json$/]);
      break;
    case 'Antigravity':
      for(const suffix of ['','-cli','-ide','-insiders','-acp']) {
        const dir='antigravity'+suffix;
        walk(roots.gemini,[dir,'conversations',/^[\w-]+\.db$/],path=>path.slice(0,-3));
        walk(roots.gemini,[dir,'brain',any,'.system_generated','logs','transcript.jsonl'],
          path=>join(roots.gemini,dir,'conversations',dirname(dirname(dirname(path))).split(/[\\/]/).pop()));
      }
      break;
    case 'DSH':
      walk(roots.dsh,['sessions',any,any,/^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/],dirname);
      break;
  }
  const version=f=>Number(f.path.match(/session\.v(\d+)\.jsonl/)?.[1] || 0);
  for(const group of groups.values()) {
    group.sort((a,b)=>Number(b.path.endsWith('.db'))-Number(a.path.endsWith('.db'))
      || b.mtime-a.mtime || version(b)-version(a) || Number(b.path.endsWith('.zstd'))-Number(a.path.endsWith('.zstd')));
  }
  return groups.values();
}
