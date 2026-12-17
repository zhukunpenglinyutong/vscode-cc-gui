import { basename, join } from 'path';
import { isRecord } from './codemossJsonStore';
import { type CliEntry, type Json, entries, jsonLines, matchesWorkspace, millis, parseObject, readText, validId } from './CliHistoryFiles';
import { historyRow, messageRows, text, toolCall, toolResult } from './CliHistoryRows';

function kimiRows(lines: Json[]) {
  return lines.flatMap((row): Json[] => {
    if (row.type === 'context.append_message' && isRecord(row.message)) return messageRows(row.message,undefined,row.time);
    const event = row.event;
    if (row.type !== 'context.append_loop_event' || !isRecord(event)) return [];
    if (event.type === 'content.part') return messageRows({role:'assistant',content:[event.part]},undefined,row.time);
    if (event.type === 'tool.call') {
      const blocks = toolCall(event.toolCallId,event.name,event.args);
      return blocks.length ? [historyRow('assistant',blocks,undefined,row.time)] : [];
    }
    if (event.type === 'tool.result' && isRecord(event.result)) {
      return toolResult(event.toolCallId,event.result.output,event.result.is_error === true);
    }
    return [];
  });
}

async function kimiSession(root: string, path: string, cwd: string, signal: AbortSignal) {
  const sessionId = basename(path);
  const file = join(path,'state.json');
  const raw = await readText(root,file,signal);
  const state = parseObject(raw);
  if (!state || !validId(sessionId) || (state.sessionId && state.sessionId !== sessionId)) throw new Error('Invalid Kimi session');
  if (!matchesWorkspace(state.workDir,cwd)) return;
  const rows = kimiRows(await jsonLines(root,join(path,'agents/main/wire.jsonl'),signal));
  if (raw !== await readText(root,file,signal)) throw new Error('Kimi session changed');
  return { sessionId,cwd,title:text(state.title) || text(state.lastPrompt),rows,
    firstTimestamp:millis(state.createdAt),lastTimestamp:millis(state.updatedAt) };
}

async function piSession(root: string, path: string, cwd: string, signal: AbortSignal) {
  const lines = await jsonLines(root,path,signal);
  const [header] = lines;
  if (header?.type !== 'session' || !validId(header.id) || lines.slice(1).some(row => row.type === 'session')) {
    throw new Error('Invalid Pi session');
  }
  if (!matchesWorkspace(header.cwd,cwd)) return;
  const rows = lines.flatMap(row => row.type === 'message' && isRecord(row.message)
    ? messageRows(row.message,text(row.id),row.timestamp) : []);
  const name = lines.find(row => row.type === 'session_info' && text(row.name))?.name;
  return { sessionId:header.id,cwd,title:text(name),rows,firstTimestamp:millis(header.timestamp),
    lastTimestamp:millis(lines.at(-1)?.timestamp ?? header.timestamp) };
}

export async function wireHistory(provider: 'pi' | 'kimi', root: string, cwd: string, signal: AbortSignal, id?: string) {
  const sessions: CliEntry[] = [];
  let partial = false;
  for (const dir of entries(root,true)) {
    const files = provider === 'pi' ? entries(dir).filter(path => path.endsWith('.jsonl')) : entries(dir,true);
    for (const file of files) {
      signal.throwIfAborted();
      if (provider === 'kimi' && id && basename(file) !== id) continue;
      try {
        const entry = await (provider === 'pi' ? piSession : kimiSession)(root,file,cwd,signal);
        if (!entry || (id && id !== entry.sessionId)) continue;
        const {rows} = entry;
        const title = entry.title || text(rows.find(row => row.type === 'user' && row.content)?.content).slice(0,120);
        sessions.push({ ...entry,title,messageCount:rows.length,rows:id ? rows : undefined });
      } catch {
        signal.throwIfAborted();
        partial = true;
      }
    }
  }
  return {sessions,partial};
}
