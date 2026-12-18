import { randomUUID } from 'crypto';
import { realpathSync } from 'fs';
import { isAbsolute } from 'path';
import type { Webview } from 'vscode';
import { isValidSessionId } from './historyEntrypoint';
import { captureListedFile, removeListedFile, verifyListedFile, type ListedFile } from './historyDeletionFile';

interface Request {
  ids: string[];
  requestId?: string;
  provider?: string;
  listId?: string;
}
type Code = ReturnType<typeof removeListedFile> | 'notListed' | 'ambiguous' | 'refresh' | 'readOnly';
export type CheckHistoryBusy = (provider: string, sessionId: string) => boolean;
export type CleanupHistory = (provider: string, ids: string[]) => Promise<void>;

function validKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && isValidSessionId(value);
}

function parseRequest(content: string, batch: boolean): Request {
  if (typeof content !== 'string') return { ids: [] };
  const raw = content.trim();
  let input: unknown;
  try {
    input = raw.startsWith('{') || raw.startsWith('[') ? JSON.parse(raw) : raw;
  } catch {
    return { ids: [] };
  }
  if (typeof input === 'string' || Array.isArray(input)) {
    input = batch ? { sessionIds: input } : { sessionId: input };
  }
  if (!input || typeof input !== 'object') return { ids: [] };
  const requestId = 'requestId' in input && validKey(input.requestId) ? input.requestId : undefined;
  const provider = 'provider' in input && validKey(input.provider) ? input.provider : undefined;
  const listId = 'listId' in input && validKey(input.listId) ? input.listId : undefined;
  const invalid = { ids: [], requestId, provider };
  if (('provider' in input && !provider) || ('requestId' in input && (!requestId || !provider))
    || ('listId' in input && !listId)) return invalid;
  const values: unknown = batch
    ? ('sessionIds' in input && !('sessionId' in input) && input.sessionIds)
    : ('sessionId' in input && !('sessionIds' in input) && [input.sessionId]);
  if (!Array.isArray(values) || !values.length || !values.every(validKey)) return invalid;
  return { ids: [...new Set(values)], requestId, provider, listId };
}

function realWorkspace(workspace: string): string | undefined {
  try {
    return isAbsolute(workspace) ? realpathSync(workspace) : undefined;
  } catch {
    return;
  }
}

/** One immutable scope per history response. Only native paths from that response may be removed. */
export class HistoryDeleteList {
  readonly listId = randomUUID();
  readonly workspace: string | undefined;
  readonly provider: string;
  private readonly targets = new Map<string, ListedFile | 'unverified' | 'ambiguous'>();
  readonly providerChanged: boolean;
  readonly workspaceChanged: boolean;

  constructor(provider: string, workspace: string, previous?: HistoryDeleteList) {
    this.provider = provider;
    this.workspace = realWorkspace(workspace);
    this.providerChanged = !!previous && (previous.providerChanged || previous.provider !== provider);
    this.workspaceChanged = !!previous && (previous.workspaceChanged || previous.workspace !== this.workspace);
  }

  include(id: string, root: string, file: string): void {
    const existing = this.targets.get(id);
    if (existing) {
      this.targets.set(id, 'ambiguous');
      return;
    }
    this.targets.set(id, captureListedFile(root, file) ?? 'unverified');
  }

  verifiesClaudeRow(id: string, root: string) {
    const target = this.targets.get(id);
    return this.provider === 'claude' && !!this.workspace && !!target && typeof target !== 'string'
      && target.root === root && verifyListedFile(target, 'claude', id, this.workspace) === 'verified';
  }

  remove(id: string, busy: CheckHistoryBusy): Code {
    if (this.provider !== 'claude' && this.provider !== 'codex' && this.provider !== 'omp') return 'readOnly';
    if (!this.workspace) return 'refresh';
    const target = this.targets.get(id);
    if (!target) return 'notListed';
    if (typeof target === 'string') return target;
    if (busy(this.provider, id)) return 'busy';
    const code = removeListedFile(target, this.provider, id, this.workspace);
    if (code === 'deleted') this.targets.delete(id);
    return code;
  }
}

export class HistoryDeletion {
  private readonly lists = new WeakMap<Webview, HistoryDeleteList>();
  private readonly received = new WeakMap<Webview, Set<string>>();

  providerFor(view: Webview, workspace: string, listId?: string): string | undefined {
    const list = this.lists.get(view);
    if (!list?.workspace || list.workspace !== realWorkspace(workspace)) return;
    if (listId && list.listId !== listId) return;
    return list.provider;
  }

  verifiesClaudeRow(view: Webview, id: string, root: string) {
    return this.lists.get(view)?.verifiesClaudeRow(id, root) === true;
  }

  private alreadyReceived(view: Webview, requestId: string): boolean {
    const ids = this.received.get(view) ?? new Set<string>();
    if (ids.has(requestId)) return true;
    ids.add(requestId);
    if (ids.size > 1024) {
      const first = ids.values().next();
      if (!first.done) ids.delete(first.value);
    }
    this.received.set(view, ids);
    return false;
  }

  begin(view: Webview, provider: string, workspace: string): HistoryDeleteList {
    const list = new HistoryDeleteList(provider, workspace, this.lists.get(view));
    this.lists.set(view, list);
    return list;
  }

  async run(
    view: Webview, content: string, batch: boolean, workspace: string,
    busy: CheckHistoryBusy, cleanup: CleanupHistory,
  ): Promise<void> {
    const list = this.lists.get(view);
    const request = parseRequest(content, batch);
    const { ids, provider = list?.provider, listId, requestId } = request;
    if (requestId && this.alreadyReceived(view, requestId)) return;
    const verified = list && provider === this.providerFor(view, workspace)
      && (listId ? listId === list.listId
        : !list.workspaceChanged && (!list.providerChanged || !!request.provider));
    const results = ids.map(sessionId => {
      const code = verified ? list.remove(sessionId, busy) : 'refresh';
      return { sessionId, code, success: code === 'deleted' };
    });
    const sessionIds = results.filter(item => item.success).map(item => item.sessionId);
    let warning: string | undefined;
    if (sessionIds.length && provider) {
      try {
        await cleanup(provider, sessionIds);
      } catch {
        // The native file is already deleted. Report metadata failure without prompting a second delete.
        warning = 'metadata';
      }
    }
    const success = ids.length > 0 && ids.length === sessionIds.length;
    const error = !ids.length ? 'invalidRequest' : results.find(item => !item.success)?.code;
    await view.postMessage({
      type: batch ? 'delete_history_sessions_result' : 'delete_history_session_result',
      content: JSON.stringify({
        success, requestId, provider, listId, results, sessionIds, deleted: sessionIds.length,
        sessionId: batch ? undefined : ids[0], error, warning,
      }),
    });
  }
}
