import { existsSync, statSync } from 'fs';
import { join } from 'path';
import type { Webview } from 'vscode';
import { callWindowFunction } from '../handlers/helpers';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import { requestObject } from './chatRequest';
import { cliHistoryRoot, type Json } from './CliHistoryFiles';
import { isRecord } from './codemossJsonStore';
import { geminiTranscript, geminiWorkspace } from './GeminiHistory';
import { geminiId, geminiParentSteps, resolveGeminiAgent, type ParentSteps } from './GeminiSubagentParser';
import { databaseVersion, readDatabase } from './HistoryDatabase';
import { evidenceOwner } from './PageChannel';

type Target = { toolUseId: string; agentId?: string };
type Cache = { file: string; cwd: string; version: string; parent: ParentSteps };
type Page = { cache?: Cache; pending: Map<string, AbortController> };
const staleMs = 15 * 60_000;
const failure = 'gemini_history_unverified';

function validKey(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s\x00-\x1f]{1,512}$/.test(value);
}

function target(value: unknown): value is Target {
  return isRecord(value) && validKey(value.toolUseId)
    && (value.agentId === undefined || (typeof value.agentId === 'string' && (!value.agentId.trim() || geminiId.test(value.agentId.trim()))));
}

function parseRequest(content: string, history: boolean, sessionId: string) {
  const data = requestObject(content);
  if (data?.provider !== 'gemini' || data.sessionId !== sessionId || !geminiId.test(sessionId)) return;
  if (history) {
    if (target(data)) return { key: 'history:' + data.toolUseId, targets: [data] };
    return;
  }
  const { agents, requestId } = data;
  if (!validKey(requestId) || !Array.isArray(agents) || !agents.length || agents.length > 64 || !agents.every(target)) return;
  return { key: 'statuses', targets: agents, requestId };
}

async function parentSteps(page: Page, root: string, cwd: string, file: string, signal: AbortSignal) {
  const version = databaseVersion(root, file);
  const cached = page.cache;
  if (cached?.file === file && cached.cwd === cwd && cached.version === version) return cached.parent;
  const parent = await readDatabase(root, file, signal, query => {
    if (!geminiWorkspace(query, cwd)) throw new Error('Unverified parent');
    return geminiParentSteps(query("SELECT step_type,step_payload FROM steps WHERE step_type IN (101,132,'101','132','tool') ORDER BY idx"));
  });
  signal.throwIfAborted();
  page.cache = { file, cwd, version, parent };
  return parent;
}

function stale(file: string) {
  const wal = file + '-wal';
  return Date.now() - Math.max(statSync(file).mtimeMs, existsSync(wal) ? statSync(wal).mtimeMs : 0) > staleMs;
}

async function lookup(root: string, binding: ChatBinding, page: Page, targets: Target[], history: boolean, signal: AbortSignal) {
  const { cwd, sessionId } = binding;
  const path = (id: string) => join(root, 'conversations', id + '.db');
  const parent = await parentSteps(page, root, cwd, path(sessionId), signal);
  signal.throwIfAborted();
  const resolved = targets.map(({ toolUseId, agentId }) => ({
    toolUseId, agentId: resolveGeminiAgent(parent, toolUseId, agentId),
  }));
  // Only a batch can tell whether a missing child is waiting for a busy sibling.
  const quiet = !history && stale(path(sessionId)) && resolved.every(({ agentId }) =>
    !agentId || !existsSync(path(agentId)) || stale(path(agentId)));
  const statuses: Json[] = [];
  for (const { toolUseId, agentId } of resolved) {
    if (!agentId || agentId === sessionId.toLowerCase()) {
      statuses.push(quiet
        ? { toolUseId, success: true, status: 'error', completed: true, error: 'gemini_child_stopped' }
        : { toolUseId, success: false, status: 'running', completed: false, code: 'unresolved_child' });
      continue;
    }
    const resultText = parent.completions.get(agentId);
    const file = path(agentId);
    const exists = existsSync(file);
    const stopped = !resultText && (exists ? stale(file) : quiet);
    const row: Json = { toolUseId, agentId, resultText, success: !!resultText || exists || stopped,
      status: resultText ? 'completed' : stopped ? 'error' : 'running', completed: !!resultText || stopped };
    if (stopped) row.error = 'gemini_child_stopped';
    // Status polling reads the parent only. An expanded child must independently
    // attest to the workspace before we return any part of its conversation.
    if (history && exists) {
      row.messages = await readDatabase(root, file, signal, query => {
        if (!geminiWorkspace(query, cwd)) throw new Error('Unverified child');
        return geminiTranscript(query);
      });
    }
    statuses.push(row);
  }
  return statuses;
}

export class GeminiSubagents {
  private readonly pages = new WeakMap<Webview, Page>();

  invalidate(view: Webview) {
    const page = this.pages.get(view);
    this.pages.delete(view);
    page?.pending.forEach(controller => controller.abort());
  }

  async handle(message: BridgeMessage, binding: ChatBinding, trusted: () => boolean) {
    const { webview, event, content } = message;
    const { sessionId, provider } = binding;
    const history = event === 'load_subagent_session';
    const request = parseRequest(content, history, sessionId);
    const owner = evidenceOwner(webview);
    if (!request || !owner || provider !== 'gemini' || binding.page.view !== webview || !trusted()) return false;
    const page: Page = this.pages.get(webview) ?? { pending: new Map() };
    this.pages.set(webview, page);
    const { key, targets, requestId } = request;
    page.pending.get(key)?.abort();
    const job = new AbortController();
    page.pending.set(key, job);
    const current = () => this.pages.get(webview) === page && page.pending.get(key) === job
      && evidenceOwner(webview) === owner && binding.page.view === webview && binding.sessionId === sessionId && binding.provider === provider && trusted();
    const timer = setTimeout(() => job.abort(), 12000);
    const publish = (result: Json) => callWindowFunction(webview,
      history ? 'onSubagentHistoryLoaded' : 'onSubagentStatusesLoaded', { provider, sessionId, requestId, ...result });
    try {
      const statuses = await lookup(cliHistoryRoot('gemini'), binding, page, targets, history, job.signal);
      if (!current()) return false;
      const success = statuses.every(row => row.success === true);
      publish(history ? statuses[0] : { success, statuses });
      return success;
    } catch {
      if (current()) publish({ success: false, code: job.signal.aborted ? 'timeout' : 'read_failed', error: failure,
        ...(history ? { toolUseId: targets[0].toolUseId, status: 'error' } : { statuses: [] }) });
      return false;
    } finally {
      clearTimeout(timer);
      if (page.pending.get(key) === job) page.pending.delete(key);
    }
  }
}
