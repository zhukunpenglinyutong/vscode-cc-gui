import { randomUUID } from 'crypto';
import type { ExtensionContext, Webview } from 'vscode';
import { isCliOnlyProvider, validCliModel, type CliToolId } from '../../cli/cliTools';
import { postJson } from '../handlers/helpers';
import { isRecord } from './codemossJsonStore';
import type { ChatBinding } from './ChatSessions';
import { workspaceImageLoader } from './ClaudeHistoryImages';
import { type CliEntry, cliHistoryRoot, matchesWorkspace, millis, validId } from './CliHistoryFiles';
import { remoteRows, text } from './CliHistoryRows';
import { DshHistoryReader } from './DshHistoryReader';
import { GeminiSubagents } from './GeminiSubagents';
import { geminiHistory } from './GeminiHistory';
import { GrokHistoryReader } from './GrokHistoryReader';
import { SQLiteUnavailable } from './HistoryDatabase';
import type { HistorySnapshot } from './HistoryRecovery';
import { HistoryAnnotations } from './historyAnnotations';
import { miniMaxHistory } from './MiniMaxHistoryIndex';
import { OmpHistoryReader } from './OmpHistoryReader';
import { openCodeHistory } from './OpenCodeHistory';
import { evidenceOwner } from './PageChannel';
import { wireHistory } from './WireHistory';
import { ZcodeHistoryReader } from './ZcodeHistoryReader';

type Scan = {sessions: CliEntry[]; partial?: boolean};
type Listing = { listId: string; provider: CliToolId; cwd: string; controller: AbortController; ids: Set<string> };

async function remoteHistory(context: ExtensionContext, provider: 'zcode'|'dsh', cwd: string, signal: AbortSignal, id?: string) {
  const reader = provider === 'dsh' ? new DshHistoryReader(context) : new ZcodeHistoryReader(context);
  const result = await reader.getSessionsForProject(cwd,signal);
  if (!result.success) throw new Error('CLI history unavailable');
  const sessions: CliEntry[] = [];
  for (const row of result.sessions) {
    if (!isRecord(row) || row.provider !== provider || !matchesWorkspace(row.cwd,cwd) || !validId(row.sessionId)) continue;
    sessions.push({sessionId:row.sessionId,cwd,title:text(row.title),model:text(row.model),
      messageCount:typeof row.messageCount === 'number' ? row.messageCount : undefined,
      firstTimestamp:millis(row.firstTimestamp),lastTimestamp:millis(row.lastTimestamp)});
  }
  if (id) {
    const target = sessions.filter(s=>s.sessionId === id);
    if (target.length !== 1) return {sessions:[]};
    signal.throwIfAborted();
    target[0].rows = remoteRows(await reader.getSessionMessages(id,cwd,signal));
    return {sessions:target};
  }
  return {sessions};
}

function scan(context: ExtensionContext, provider: CliToolId, cwd: string, signal: AbortSignal, id?: string): Scan | Promise<Scan> {
  const root = cliHistoryRoot(provider);
  signal.throwIfAborted();
  switch (provider) {
    case 'dsh':
    case 'zcode': return remoteHistory(context,provider,cwd,signal,id);
    case 'grok':
    case 'omp': {
      const reader = provider === 'grok' ? new GrokHistoryReader(root,workspaceImageLoader(cwd)) : new OmpHistoryReader(root);
      const sessions = reader.listSessionsForProject(cwd).filter(row=>matchesWorkspace(row.cwd,cwd));
      return {sessions:sessions.filter(row=>!id || id === row.sessionId)
        .map(row=>({...row,rows:id ? reader.getSessionMessages(id,cwd) : undefined}))};
    }
    case 'pi':
    case 'kimi': return wireHistory(provider,root,cwd,signal,id);
    case 'opencode': return openCodeHistory(root,cwd,signal,id);
    case 'minimax': return miniMaxHistory(root,cwd,signal,id);
    case 'gemini': return geminiHistory(root,cwd,signal,id);
  }
}

function unique(scan: Scan) {
  const byId = new Map<string,CliEntry|undefined>();
  for (const row of scan.sessions) {
    if (validId(row.sessionId)) byId.set(row.sessionId,byId.has(row.sessionId) ? undefined : row);
  }
  const sessions = [...byId.values()].filter((row): row is CliEntry => !!row);
  if (!sessions.length && (scan.partial || scan.sessions.length)) throw new Error('No reliable history');
  return sessions.sort((a,b)=>millis(b.lastTimestamp)-millis(a.lastTimestamp));
}

function summary(entry: CliEntry, provider: CliToolId, annotations: ReturnType<HistoryAnnotations['read']>) {
  const {sessionId,cwd,messageCount,model} = entry;
  const favorite = annotations.favorites[sessionId];
  const manual = annotations.vscTitles[sessionId];
  return {sessionId,provider,cwd,title:manual || entry.title || sessionId,hasCustomTitle:!!manual,messageCount,
    model:validCliModel(model) ? model : undefined,
    firstTimestamp:new Date(millis(entry.firstTimestamp)).toISOString(),
    lastTimestamp:new Date(millis(entry.lastTimestamp || entry.firstTimestamp)).toISOString(),
    isFavorited:!!favorite,favoritedAt:favorite?.favoritedAt};
}

/** A list authorizes scoped VS annotations only. Every transcript, including a
 * restored bookmark, must independently establish its native workspace and ID. */
export class CliHistory {
  readonly gemini = new GeminiSubagents();
  private readonly lists = new WeakMap<Webview,Listing>();
  constructor(private readonly context: ExtensionContext, private readonly workspace: () => string) {}

  invalidate(webview: Webview) {
    this.gemini.invalidate(webview);
    this.lists.get(webview)?.controller.abort();
    this.lists.delete(webview);
  }

  listed(binding: ChatBinding, id: string, listId: string) {
    const list = this.lists.get(binding.page.view);
    return list?.listId === listId && list.provider === binding.provider && list.cwd === this.workspace() && list.ids.has(id);
  }

  async list(provider: CliToolId, webview: Webview, current: () => boolean, cliRequestId?: string) {
    const cwd = this.workspace();
    const controller = new AbortController();
    const list = {listId:randomUUID(),provider,cwd,controller,ids:new Set<string>()};
    this.invalidate(webview);
    this.lists.set(webview,list);
    const active = () => this.lists.get(webview) === list && !!evidenceOwner(webview) && current() && cwd === this.workspace();
    try {
      const pending = scan(this.context,provider,cwd,controller.signal);
      const result = pending instanceof Promise ? await pending : pending;
      if (!active()) return false;
      const annotations = new HistoryAnnotations(this.context.globalState,cwd,provider).read();
      const sessions = unique(result).map(entry=>summary(entry,provider,annotations));
      list.ids = new Set(sessions.map(row=>row.sessionId));
      postJson(webview,'history_data',{provider,cliRequestId,listId:list.listId,success:true,sessions,
        partial:result.partial || sessions.length !== result.sessions.length});
      return true;
    } catch (error) {
      if (active()) postJson(webview,'history_data',{provider,cliRequestId,success:false,error:error instanceof SQLiteUnavailable
        ? error.message : 'Could not read CLI history. Check the CLI, login and history directory, then refresh.'});
      return false;
    }
  }

  async transcript(provider: CliToolId, id: string, signal = new AbortController().signal) {
    const cwd = this.workspace();
    if (!cwd || !validId(id) || signal.aborted) return;
    const sessions = unique(await scan(this.context,provider,cwd,signal,id));
    const [session] = sessions;
    if (signal.aborted || cwd !== this.workspace() || sessions.length !== 1 || session.sessionId !== id
        || !matchesWorkspace(session.cwd,cwd) || !session.rows?.length) return;
    return {...session,rows:session.rows};
  }

  async read(binding: ChatBinding, id: string, signal: AbortSignal): Promise<HistorySnapshot | undefined> {
    const {provider,page} = binding;
    const view = page.view;
    const cwd = this.workspace();
    if (!isCliOnlyProvider(provider) || !validId(id) || signal.aborted || !matchesWorkspace(binding.cwd,cwd)) return;
    const session = await this.transcript(provider,id,signal);
    if (!session || signal.aborted || page.view !== view || !evidenceOwner(view) || cwd !== this.workspace()) return;
    const manual = new HistoryAnnotations(this.context.globalState,cwd,provider).read().vscTitles[id];
    return {rows:session.rows,title:manual || session.title,generated:!manual,
      model:validCliModel(session.model) ? session.model : undefined};
  }
}
