import { existsSync, statSync } from 'fs';
import { basename, join } from 'path';
import { fileURLToPath } from 'url';
import {
  walkLengthDelimited, agentDisplayText, agentThinkingSummaries, checkpointSummaryText,
  checkpointTimestampMs, extractStepToolCalls, extractStepToolResultText,
} from '../../../ai-bridge/services/gemini/stored-step-decoder.js';
import { isRecord } from './codemossJsonStore';
import { type CliEntry, type Json, entries, matchesWorkspace, millis, parseObject, readText } from './CliHistoryFiles';
import { historyRow, text, toolCall, toolResult } from './CliHistoryRows';
import { geminiId } from './GeminiSubagentParser';
import { type Query, readDatabase, requireSQLite } from './HistoryDatabase';

function fields(bytes: Uint8Array, number: number) {
  const values: Uint8Array[] = [];
  walkLengthDelimited(bytes,(field,value)=>{
    if (field === number) values.push(value);
    return false;
  });
  return values;
}

function value(bytes: Uint8Array, index: number, inner?: number) {
  const field = fields(bytes,index)[0];
  const data = field && inner ? fields(field,inner)[0] : field;
  return data ? Buffer.from(data).toString('utf8') : '';
}

function prompt(payload: Uint8Array) {
  return value(payload,19,2) || value(payload,1);
}

function decodeStep(step: Json, tools: Set<string>) {
  const data = step.step_payload;
  if (!(data instanceof Uint8Array)) return [];
  const type = step.step_type;
  if (type === 14 || type === 'user') {
    const content = prompt(data);
    return content ? [historyRow('user',[{type:'text',text:content}])] : [];
  }
  if (type === 23) {
    const summary = checkpointSummaryText(data);
    const timestamp = checkpointTimestampMs(data);
    return summary ? [historyRow('user',[{type:'text',text:summary}],undefined,timestamp,
      {isCompactSummary:true,summarizeMetadata:{native:true,status:'completed',timestamp}})] : [];
  }
  const rows: Json[] = [];
  if (type === 15 || type === 'agent') {
    const visible = agentDisplayText(data) || value(data,2);
    const thoughts = agentThinkingSummaries(data).filter(t=>t!==visible);
    const legacy = !visible && !fields(data,20).some(b=>fields(b,11).length || fields(b,14).length);
    for (const t of thoughts) {
      rows.push(historyRow('assistant',[legacy ? {type:'text',text:t} : {type:'thinking',thinking:t}]));
    }
    if (visible) rows.push(historyRow('assistant',[{type:'text',text:visible}]));
  }
  if (type === 15 || type === 132) {
    for (const {callId,name,input} of extractStepToolCalls(type,data)) {
      if (!callId) continue;
      if (!tools.has(callId)) rows.push(historyRow('assistant',toolCall(callId,name,input)));
      tools.add(callId);
      if (type === 132) rows.push(...toolResult(callId,extractStepToolResultText(data),step.status === 4 || step.status === 5));
    }
  }
  return rows;
}

export function geminiWorkspace(query: Query, cwd: string, summary?: Json) {
  let uris: unknown[] = [];
  if (query("SELECT name FROM sqlite_master WHERE type='table' AND name='trajectory_metadata_blob'").length) {
    const data = query('SELECT data FROM trajectory_metadata_blob LIMIT 1')[0]?.data;
    if (data instanceof Uint8Array) {
      uris = fields(data,1).map(b=>value(b,1)).filter(Boolean);
      if (!uris.length && value(data,7)) uris = [value(data,7)];
    }
  }
  if (!uris.length && Array.isArray(summary?.WorkspaceURIs)) uris = summary.WorkspaceURIs;
  return uris.some(uri=>typeof uri === 'string' && uri.startsWith('file://') && matchesWorkspace(fileURLToPath(uri),cwd));
}

export function geminiTranscript(query: Query) {
  const tools = new Set<string>();
  return query('SELECT step_type,step_payload,status FROM steps ORDER BY idx').flatMap(row => decodeStep(row, tools));
}

function conversation(query: Query, cwd: string, summary: Json | undefined, load: boolean) {
  if (!geminiWorkspace(query,cwd,summary)) return;
  const [first] = query("SELECT step_payload FROM steps WHERE step_type=14 OR step_type='user' ORDER BY idx LIMIT 1");
  const title = text(summary?.Title) || (first?.step_payload instanceof Uint8Array ? prompt(first.step_payload).slice(0,120) : '');
  const rows = load ? geminiTranscript(query) : undefined;
  const count = query("SELECT COUNT(*) AS count FROM steps WHERE step_type IN (14,15,'user','agent')")[0]?.count;
  return {cwd,title,rows,messageCount:typeof count === 'number' ? count : undefined};
}

export async function geminiHistory(root: string, cwd: string, signal: AbortSignal, id?: string) {
  requireSQLite();
  const cache = join(root,'cache/conversation_metadata.json');
  const metadata = existsSync(cache) ? parseObject(await readText(root,cache,signal)) : undefined;
  const index = isRecord(metadata?.conversations) ? metadata.conversations : {};
  const sessions: CliEntry[] = [];
  let partial = false;
  for (const file of entries(join(root,'conversations'))) {
    const sessionId = basename(file,'.db');
    if (!file.endsWith('.db') || !geminiId.test(sessionId)
      || (id && id !== sessionId)) continue;
    const item = index[sessionId];
    if (isRecord(item) && item.is_internal === true) continue;
    const summary = isRecord(item) && isRecord(item.summary) ? item.summary : undefined;
    if (summary && (summary.ID !== sessionId || text(summary.AgentName))) continue;
    try {
      const entry = await readDatabase(root,file,signal,query=>conversation(query,cwd,summary,!!id));
      if (entry) sessions.push({...entry,sessionId,lastTimestamp:millis(summary?.UpdatedAt) || statSync(file).mtimeMs});
    } catch {
      signal.throwIfAborted();
      partial = true;
    }
  }
  return {sessions,partial};
}
