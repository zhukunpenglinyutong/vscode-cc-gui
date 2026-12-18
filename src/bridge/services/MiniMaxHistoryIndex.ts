import { existsSync } from 'fs';
import { basename, join, relative } from 'path';
import { isRecord } from './codemossJsonStore';
import { type CliEntry, type Json, entries, jsonLines, matchesWorkspace, millis, parseObject, readText, validId } from './CliHistoryFiles';
import { messageRows, text } from './CliHistoryRows';
import { readDatabase } from './HistoryDatabase';
import { MiniMaxHistoryReader } from './MiniMaxHistoryReader';

function metadata(row: Json) {
  const record = parseObject(row.record_json);
  const get = (field: string) => {
    const camel = field.replace(/_([a-z])/g,(_,c: string)=>c.toUpperCase());
    return row[field] ?? row[camel] ?? record?.[camel] ?? record?.[camel[0].toUpperCase()+camel.slice(1)];
  };
  return { id:get('session_id'),cwd:get('workspace_dir'),title:text(get('title')),dir:text(get('history_relative_dir')),
    firstTimestamp:millis(get('created_at_ms')),lastTimestamp:millis(get('updated_at_ms')),
    visible:!['hidden','peek'].includes(text(get('visibility'))) && !['peek','cron'].includes(text(get('session_kind')))
      && !get('parent_session_id') && !['true','1'].includes(String(get('archived'))) };
}

function userMessage(msg: Json) {
  if (msg.role !== 'user') return msg;
  const range = msg.canonicalTextRange;
  const blocks = Array.isArray(msg.content) ? msg.content.filter(isRecord) : [];
  let content = text(msg.content) || blocks.filter(b=>b.type==='text').map(b=>text(b.text)).join('');
  if (isRecord(range) && typeof range.startOffset === 'number' && typeof range.endOffset === 'number'
      && range.endOffset > range.startOffset && range.startOffset >= 0) {
    content = content.slice(range.startOffset,range.endOffset);
  }
  const visible = text(msg.genuineUserQueryText) || content.replace(
    /^(?:<(system-reminder|plugin-hook-context|mcode-tools-master-reminder|media-output-reminder|memory-skill-reminder)(?:\s[^>]*)?>[\s\S]*?<\/\1>\s*)+/, '');
  return {role:'user',content:[{type:'text',text:visible}, ...blocks.filter(b=>b.type==='image')]};
}

function body(row: Json) { return isRecord(row.message) ? row.message : row; }

async function transcript(root: string, dir: string, signal: AbortSignal) {
  const active = await jsonLines(root,join(dir,'messages.jsonl'),signal);
  const first = active[0];
  if (first && body(first).role === 'compactionSummary') {
    const last = entries(join(dir,'snapshots')).filter(path=>/^g.*\.jsonl$/.test(basename(path))).sort().at(-1);
    if (last) {
      const prefix = await jsonLines(root,last,signal);
      const ids = new Set(prefix.map(row=>row.message_id).filter(validId));
      return [...prefix,...active.filter(row=>!validId(row.message_id) || !ids.has(row.message_id))];
    }
  }
  return active;
}

export async function miniMaxHistory(root: string, cwd: string, signal: AbortSignal, id?: string) {
  const reader = new MiniMaxHistoryReader(root);
  const sessions: CliEntry[] = reader.listSessionsForProject(cwd)
    .filter(row=>matchesWorkspace(row.cwd,cwd) && (!id || row.sessionId === id))
    .map(row=>({...row,rows:id ? reader.getSessionMessages(id,cwd) : undefined}));
  const base = join(root,'v2/sessions');
  const dirs = [0,1,2,3].reduce(paths=>paths.flatMap(dir=>entries(dir,true)),[base])
    .filter(dir=>existsSync(join(dir,'messages.jsonl')));
  if (!dirs.length) return {sessions};
  const db = join(root,'v2/sqlite/runtime-state.sqlite');
  const index = await readDatabase(root,db,signal,query=>query('SELECT * FROM local_runtime_sessions').map(metadata))
    .catch(error=>{ if (!sessions.length) throw error; });
  if (!index) return {sessions,partial:true};
  const byId = new Map(index.map(row=>[row.id,row]));
  let partial = false;
  for (const dir of dirs) {
    signal.throwIfAborted();
    try {
      const manifest = parseObject(await readText(root,join(dir,'manifest.json'),signal));
      const sessionId = manifest?.sessionId;
      if (!validId(sessionId) || (id && sessionId !== id)) continue;
      const info = byId.get(sessionId);
      if (!info?.visible || !matchesWorkspace(info.cwd,cwd)
          || (info.dir && relative(base,dir).replace(/\\/g,'/') !== info.dir.replace(/\\/g,'/'))) continue;
      const messages = await transcript(root,dir,signal);
      const rows = messages.flatMap(row=>messageRows(userMessage(body(row)),text(row.message_id),row.timestamp));
      sessions.push({sessionId,cwd,title:info.title || text(rows.find(row=>row.type==='user')?.content).slice(0,120),
        firstTimestamp:info.firstTimestamp || millis(manifest?.createdAtMs),
        lastTimestamp:info.lastTimestamp || millis(manifest?.updatedAtMs),
        messageCount:messages.filter(row=>body(row).role!=='toolResult').length,rows:id ? rows : undefined});
    } catch {
      signal.throwIfAborted();
      partial = true;
    }
  }
  return {sessions,partial};
}
