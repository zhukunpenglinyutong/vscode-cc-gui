import { createReadStream } from 'fs';
import { createInterface } from 'readline';
import { basename, join } from 'path';
import { isRecord } from './codemossJsonStore';
import { type CliEntry, type Json, entries, fileVersion, jsonLines, matchesWorkspace, millis, parseObject, readText, validId } from './CliHistoryFiles';
import { messageRows, text } from './CliHistoryRows';
import { KimiWireParser } from './KimiWireParser';

async function kimiSession(root: string, path: string, cwd: string, signal: AbortSignal, load: boolean) {
  const sessionId = basename(path);
  const file = join(path,'state.json');
  const raw = await readText(root,file,signal);
  const state = parseObject(raw);
  if (!state || !validId(sessionId) || (state.sessionId && state.sessionId !== sessionId)) throw new Error('Invalid Kimi session');
  if (!matchesWorkspace(state.workDir,cwd)) return;
  const wire = join(path, 'agents/main/wire.jsonl');
  const version = fileVersion(root, wire);
  const parser = new KimiWireParser(load);
  const input = createReadStream(wire, { encoding: 'utf8', signal });
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      signal.throwIfAborted();
      parser.append(line);
    }
  } finally {
    input.destroy();
  }
  signal.throwIfAborted();
  if (version !== fileVersion(root, wire)) throw new Error('Kimi history changed');
  if (raw !== await readText(root,file,signal)) throw new Error('Kimi session changed');
  return { sessionId,cwd,title:text(state.title) || text(state.lastPrompt) || parser.title,
    rows: parser.rows, messageCount: parser.messageCount,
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
  return { sessionId:header.id,cwd,title:text(name),rows,messageCount:rows.length,firstTimestamp:millis(header.timestamp),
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
        const entry = provider === 'pi' ? await piSession(root,file,cwd,signal) : await kimiSession(root,file,cwd,signal,!!id);
        if (!entry || (id && id !== entry.sessionId)) continue;
        const {rows} = entry;
        const title = entry.title || text(rows.find(row => row.type === 'user' && row.content)?.content).slice(0,120);
        sessions.push({ ...entry,title,rows:id ? rows : undefined });
      } catch {
        signal.throwIfAborted();
        partial = true;
      }
    }
  }
  return {sessions,partial};
}
