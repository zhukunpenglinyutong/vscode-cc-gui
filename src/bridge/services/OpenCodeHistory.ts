import { existsSync } from 'fs';
import { basename, join } from 'path';
import { isRecord } from './codemossJsonStore';
import { type CliEntry, type Json, entries, matchesWorkspace, millis, parseObject, readText, validId } from './CliHistoryFiles';
import { historyRow, text, toolCall, toolResult } from './CliHistoryRows';
import { type Query, readDatabase } from './HistoryDatabase';

function decodeMessage(message: Json, parts: Json[]) {
  const role = message.role;
  if (role !== 'user' && role !== 'assistant') return [];
  const blocks: Json[] = [];
  const results: Json[] = [];
  for (const part of parts) {
    if (part.type === 'text' && text(part.text)) blocks.push({type:'text',text:part.text});
    if (part.type === 'reasoning' && text(part.text)) blocks.push({type:'thinking',thinking:part.text});
    if (part.type !== 'tool' || !isRecord(part.state)) continue;
    const {input,status,output,error} = part.state;
    blocks.push(...toolCall(part.callID,part.tool,input));
    if (status === 'completed' || status === 'error') {
      results.push(...toolResult(part.callID,output ?? error,status === 'error'));
    }
  }
  const timestamp = isRecord(message.time) ? message.time.created : message.time_created;
  return blocks.length ? [historyRow(role,blocks,text(message.id),timestamp),...results] : [];
}

function databaseRows(query: Query, id: string) {
  const messages = query('SELECT id,data,time_created FROM message WHERE session_id=? ORDER BY time_created,id',id);
  const parts = query('SELECT message_id,data FROM part WHERE session_id=? ORDER BY time_created,id',id);
  const byMessage = new Map<string,Json[]>();
  for (const row of parts) {
    const part = parseObject(row.data);
    if (!part || !validId(row.message_id)) continue;
    const list = byMessage.get(row.message_id) ?? [];
    list.push(part);
    byMessage.set(row.message_id,list);
  }
  return messages.flatMap(row => {
    const msg = parseObject(row.data);
    if (!msg || !validId(row.id)) return [];
    return decodeMessage({...msg,id:row.id,time_created:row.time_created},byMessage.get(row.id) ?? []);
  });
}

function modelId(value: unknown) {
  const obj = isRecord(value) ? value : parseObject(value);
  if (!obj) return text(value);
  return text(obj.providerID) && text(obj.id) ? obj.providerID + '/' + obj.id : '';
}

function databaseHistory(query: Query, cwd: string, id: string | undefined, reserved: Set<string>) {
  const sessions: CliEntry[] = [];
  for (const row of query('SELECT s.*, (SELECT count(*) FROM message WHERE session_id=s.id) AS message_count FROM session s')) {
    if (!validId(row.id)) continue;
    // Never revive a child, archived or differently scoped SQLite session from a stale JSON tree.
    reserved.add(row.id);
    if (row.parent_id || row.time_archived || !matchesWorkspace(row.directory,cwd) || (id && row.id !== id)) continue;
    sessions.push({ sessionId:row.id,cwd,title:text(row.title),model:modelId(row.model),
      firstTimestamp:millis(row.time_created),lastTimestamp:millis(row.time_updated),
      messageCount:typeof row.message_count === 'number' ? row.message_count : undefined,
      rows:id ? databaseRows(query,id) : undefined });
  }
  return sessions;
}

async function records(root: string, dir: string, signal: AbortSignal) {
  const result: Json[] = [];
  for (const file of entries(dir).filter(path => path.endsWith('.json')).sort()) {
    const record = parseObject(await readText(root,file,signal));
    if (record && (!record.id || record.id === basename(file,'.json'))) result.push(record);
  }
  return result.sort((a,b)=>created(a)-created(b));
}

function created(row: Json) {
  return isRecord(row.time) ? millis(row.time.created) : 0;
}

async function legacyHistory(root: string, cwd: string, signal: AbortSignal, id: string | undefined, reserved: Set<string>) {
  const sessions: CliEntry[] = [];
  for (const dir of entries(join(root,'session'),true)) {
    for (const row of await records(root,dir,signal)) {
      if (!validId(row.id) || reserved.has(row.id) || row.parentID || (id && row.id !== id)
        || (row.projectID && row.projectID !== basename(dir)) || !matchesWorkspace(row.directory,cwd)) continue;
      const messages = await records(root,join(root,'message',row.id),signal);
      const rows: Json[] = [];
      if (id) {
        for (const message of messages) {
          if (!validId(message.id) || message.sessionID !== id) continue;
          const parts = await records(root,join(root,'part',message.id),signal);
          rows.push(...decodeMessage(message,parts.filter(part => part.messageID === message.id
            && (!part.sessionID || part.sessionID === id))));
        }
      }
      sessions.push({sessionId:row.id,cwd,title:text(row.title),messageCount:messages.length,model:modelId(row.model),
        firstTimestamp:created(row),lastTimestamp:isRecord(row.time) ? millis(row.time.updated) : 0,rows});
    }
  }
  return sessions;
}

export async function openCodeHistory(root: string, cwd: string, signal: AbortSignal, id?: string) {
  const database = join(root,'opencode.db');
  const sessions: CliEntry[] = [];
  const reserved = new Set<string>();
  let failure: unknown;
  if (existsSync(database)) {
    try {
      sessions.push(...await readDatabase(root,database,signal,query => databaseHistory(query,cwd,id,reserved)));
    } catch (error) { failure = error; }
  }
  try {
    sessions.push(...await legacyHistory(join(root,'storage'),cwd,signal,id,reserved));
  } catch (error) { failure ??= error; }
  if (failure && !sessions.length) throw failure;
  return {sessions,partial:!!failure};
}
