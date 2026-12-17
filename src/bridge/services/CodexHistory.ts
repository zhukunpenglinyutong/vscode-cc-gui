import { randomUUID } from 'crypto';
import type { BridgeMessage } from '../types';
import { callWindowArgs, callWindowFunction, postJson } from '../handlers/helpers';
import type { ChatBinding } from './ChatSessions';
import type { CodexCall } from './CodexRuntime';
import { codexHistoryRows, fileReceipts, nativeId, threadInProject } from './CodexHistoryRows';
import { CodexSubagents } from './CodexSubagents';
import { isRecord } from './fileUndoPlan';
import { evidenceOwner } from './PageChannel';
import { requestObject } from './chatRequest';
import { repositoryMatcher } from './GitRepository';

type Data = Record<string, unknown>;
type Annotations = { name?: string; isFavorited?: boolean; favoritedAt?: number; hasCustomTitle?: boolean };
type Entry = NonNullable<ReturnType<typeof threadInProject>> & Annotations & {
  listId?: string; running: boolean; ownedElsewhere: boolean; requiresCwdConfirmation?: true;
};
type Listing = {
  listId: string;
  rows: Map<string, Entry>;
  related: Map<string, Entry>;
  remote?: string;
  visited: Set<string>;
  archived: boolean;
  cursor: string | null;
  continuation: string | null;
  pending?: string;
};

const LIST = 'codex_native_list_threads';
const PAGE = 'codex_native_list_threads_page';
const COUNT = 'codex_native_count_thread_messages';
const READ = 'codex_native_read_thread';
const actions = new Set([LIST, PAGE, COUNT, READ, 'load_subagent_statuses', 'load_subagent_session']);
const legacy = new Set(['load_history_data', 'deep_search_history']);
const failure = 'Could not read Codex history. Check the CLI and refresh history.';
const occupied = 'Codex is busy. Wait for the current turn and refresh history.';
const maxListPages = 100;
// A 10,000-turn session plus one pending prompt already needs 101 native
// pages. Allow empty and short intermediate pages within the recovery deadline.
const maxTranscriptPages = 256;

function pageCursor(value: unknown) {
  if (value == null) return null;
  if (typeof value !== 'string' || !value || value.length > 16384) throw new Error('Invalid cursor');
  return value;
}

function revision(row: Entry) {
  const { updatedAt, status, historyMode, path } = row;
  return { updatedAt, status, historyMode, path };
}

function legacyRow(row: Entry) {
  return { provider: 'codex', sessionId: row.id, title: row.name, cwd: row.cwd,
    model: row.model, running: row.running, ownedElsewhere: row.ownedElsewhere, archived: row.archived,
    lastTimestamp: row.updatedAt, isFavorited: row.isFavorited, favoritedAt: row.favoritedAt,
    hasCustomTitle: row.hasCustomTitle, requiresCwdConfirmation: row.requiresCwdConfirmation, entrypoint: 'app-server' };
}

/** Read-only projections are independent of the turn FIFO. Only the daemon sees
 * rollout paths. Keep revisions here rather than accepting paths from the page. */
export class CodexHistory {
  private readonly listings = new WeakMap<ChatBinding, Listing>();
  private readonly subagents: CodexSubagents;

  constructor(private readonly call: CodexCall,
    private readonly busy: (binding: ChatBinding, id: string) => boolean = () => false,
    private readonly matching: () => boolean = () => false,
    private readonly annotations?: (binding: ChatBinding) => (id: string) => Annotations) {
    this.subagents = new CodexSubagents(call);
  }

  supports(event: string) { return actions.has(event) || legacy.has(event); }

  listed(binding: ChatBinding, id: string) {
    return this.listings.get(binding)?.rows.get(id);
  }

  related(binding: ChatBinding, id: string) {
    return this.listings.get(binding)?.related.get(id);
  }

  async repositoryPage(binding: ChatBinding, id: string, cursor: string | null) {
    const listing = this.listings.get(binding);
    const listed = listing?.related.get(id);
    if (!listed || !listing?.remote || !this.matching()) return;
    const valid = () => {
      const match = repositoryMatcher(binding.cwd);
      return match?.remote === listing.remote && match?.(listed.cwd) === listed.cwd;
    };
    if (!valid()) return;
    const result = await this.call(binding, 'codex.readHistoryPage', { threadId: id,
      params: { limit: 100, cursor, readMode: 'paged' } });
    if (!isRecord(result) || result.error || this.related(binding, id) !== listed || !this.matching() || !valid()) return;
    const thread = threadInProject(result.thread, listed.cwd);
    const next = pageCursor(result.cursor);
    if (!thread || thread.id !== id || thread.cwd !== listed.cwd || (!next && result.complete !== true)) return;
    return { rows: codexHistoryRows(result.messages, id, undefined), cursor: next };
  }

  async handle(message: BridgeMessage, binding: ChatBinding): Promise<boolean> {
    const { event, content, webview } = message;
    if (binding.provider !== 'codex' || webview !== binding.page.view || !evidenceOwner(webview)) return false;
    if (legacy.has(event)) return content === 'codex' && this.refresh(binding);
    const payload = requestObject(content);
    if (!actions.has(event) || !payload || (payload.provider !== undefined && payload.provider !== 'codex')) return false;
    if (event.startsWith('load_subagent_')) return this.subagents.handle(message, binding, payload);
    const { requestId, threadId } = payload;
    if (typeof requestId !== 'string' || !requestId.trim() || requestId.length > 512) return false;
    const envelope = { requestType: event, requestId, source: 'native', cwd: binding.cwd,
      ...(nativeId(threadId) ? { threadId } : {}) };
    const publish = (result: Data) => {
      if (binding.page.view !== webview || !evidenceOwner(webview)) return false;
      callWindowFunction(webview, 'onCodexNativeData', { ...envelope, ...result });
      return true;
    };
    try {
      if (event === LIST || event === PAGE) {
        const listing = event === LIST ? this.begin(binding) : this.listings.get(binding);
        if (!listing || (event === PAGE && (!listing.continuation || payload.cursor !== listing.continuation))) {
          throw new Error('Stale page');
        }
        const result = await this.list(binding, listing, requestId);
        return !!result && publish(result);
      }
      if (!nativeId(threadId)) throw new Error('Missing thread');
      const row = this.listings.get(binding)?.rows.get(threadId);
      if (!row && threadId !== binding.sessionId) throw new Error('Unlisted thread');
      return publish(event === COUNT ? await this.count(binding, threadId, row)
        : await this.project(binding, threadId, payload.params));
    } catch {
      const busy = nativeId(threadId) && this.busy(binding, threadId);
      publish({ error: busy ? occupied : failure, code: busy ? 'busy' : 'read_failed' });
      return false;
    }
  }

  private begin(binding: ChatBinding) {
    const listing: Listing = { listId: randomUUID(), rows: new Map(), related: new Map(), visited: new Set(), archived: false, cursor: null,
      remote: this.matching() ? repositoryMatcher(binding.cwd)?.remote : undefined, continuation: null };
    this.listings.set(binding, listing);
    return listing;
  }

  private async list(binding: ChatBinding, listing: Listing, requestId: string) {
    const view = binding.page.view;
    const { archived, cursor } = listing;
    const expand = this.matching() && !!listing.remote;
    listing.pending = requestId;
    const result = await this.call(binding, 'codex.listThreads', { params: {
      projectPath: expand ? [] : binding.cwd, limit: 50, archived, cursor,
    } });
    if (binding.page.view !== view || !evidenceOwner(view) || this.listings.get(binding) !== listing
        || listing.pending !== requestId) return;
    if (!isRecord(result) || !Array.isArray(result.data) || result.error) throw new Error('No thread list');
    const next = pageCursor(result.nextCursor ?? result.next_cursor);
    if ((!next && result.hasMore === true) || (next && listing.visited.has(next))) throw new Error('Broken cursor');
    const rows = new Map<string, Entry>();
    const current = expand && this.matching() ? repositoryMatcher(binding.cwd) : undefined;
    const match = current?.remote === listing.remote ? current : undefined;
    const annotate = this.annotations?.(binding);
    for (const item of result.data) {
      const thread = threadInProject(item, binding.cwd);
      if (!thread) {
        const cwd = isRecord(item) && match?.(item.cwd);
        const other = cwd && threadInProject(item, cwd);
        if (!other || rows.has(other.id) || listing.rows.has(other.id) || binding.sessionId === other.id
            || archived && listing.related.has(other.id)) continue;
        rows.set(other.id, { ...other, archived: archived || other.archived, requiresCwdConfirmation: true,
          running: other.status?.type === 'active', ownedElsewhere: false });
        continue;
      }
      if (archived && listing.rows.has(thread.id) && !listing.rows.get(thread.id)?.archived) continue;
      const ownedElsewhere = this.busy(binding, thread.id);
      rows.set(thread.id, { ...thread, ...(annotate && { listId:listing.listId, ...annotate(thread.id) }), archived: archived || thread.archived, ownedElsewhere,
        running: ownedElsewhere || thread.status?.type === 'active' });
    }
    // Only original-directory rows authorize native reads, resume or annotations.
    for (const [key, row] of rows) {
      if (row.requiresCwdConfirmation) listing.related.set(key, row);
      else {
        listing.related.delete(key);
        listing.rows.set(key, row);
      }
    }
    // Native cursors are opaque. The sole synthetic continuation moves from
    // the final live page to the first archive page, and never goes to the CLI.
    if (next) listing.visited.add(next);
    else listing.visited.clear();
    listing.cursor = next;
    listing.continuation = next ?? (archived ? null : randomUUID());
    if (!next) listing.archived = true;
    return { data: [...rows.values()].map(({ path: _path, ...row }) => row),
      nextCursor: listing.continuation, hasMore: !!listing.continuation };
  }

  private async refresh(binding: ChatBinding) {
    const view = binding.page.view;
    const previous = this.listings.get(binding);
    const listing = this.begin(binding);
    try {
      let pages = 0;
      do {
        if (++pages > maxListPages) throw new Error('History limit reached');
        if (!await this.list(binding, listing, randomUUID())) return false;
      } while (listing.continuation);
      postJson(view, 'history_data', { provider: 'codex', success: true,
        sessions: [...listing.rows.values(), ...(this.matching() ? listing.related.values() : [])].map(legacyRow) });
      return true;
    } catch {
      if (this.listings.get(binding) !== listing || binding.page.view !== view || !evidenceOwner(view)) return false;
      if (previous?.rows.size) {
        this.listings.set(binding, previous);
        callWindowArgs(view, 'addToast', [failure, 'error']);
      } else postJson(view, 'history_data', { provider: 'codex', success: false, error: failure });
      return false;
    }
  }

  private async count(binding: ChatBinding, threadId: string, row?: Entry) {
    if (!row) throw new Error('Missing count target');
    const result = await this.call(binding, 'codex.countThreadMessages', { threadId, params: revision(row) });
    if (!isRecord(result) || result.threadId !== threadId || result.error
        || typeof result.messageCount !== 'number' || !Number.isSafeInteger(result.messageCount)
        || result.messageCount < 0) throw new Error('Invalid count');
    return { messageCount: result.messageCount };
  }

  private async project(binding: ChatBinding, threadId: string, options: unknown) {
    if (isRecord(options) && options.fileChangesOnly === true) {
      if (threadId !== binding.sessionId) throw new Error('Not the open conversation');
      const result = await this.call(binding, 'codex.readThread', { threadId, params: { fileChangesOnly: true } });
      if (!isRecord(result) || result.error || !isRecord(result.thread)
          || result.thread.id !== threadId) throw new Error('Invalid file history');
      const name = typeof result.thread.name === 'string' ? result.thread.name : undefined;
      return { thread: { id: threadId, name }, fileChangeMessages: fileReceipts(result.fileChangeMessages, threadId) };
    }
    const cursor = pageCursor(isRecord(options) ? options.cursor : null);
    return this.page(binding, threadId, cursor);
  }

  private async page(binding: ChatBinding, threadId: string, cursor: string | null) {
    const result = await this.call(binding, 'codex.readHistoryPage', { threadId,
      params: { limit: 100, cursor, readMode: 'paged' } });
    if (!isRecord(result) || result.error) throw new Error('No history');
    const thread = threadInProject(result.thread, binding.cwd);
    const next = pageCursor(result.cursor);
    if (!thread || thread.id !== threadId || (!next && result.complete !== true)) throw new Error('Invalid history');
    const listed = this.listings.get(binding)?.rows.get(threadId);
    if (listed && listed.cwd !== thread.cwd) throw new Error('History directory changed');
    const archived = !!listed?.archived || thread.archived;
    const busy = this.busy(binding, threadId) || thread.status?.type === 'active';
    return { thread: { id: threadId, name: thread.name, archived }, busy, cursor: next,
      rows: codexHistoryRows(result.messages, threadId, binding.cwd) };
  }

  /** Load one verified transcript before replacing a binding.
   * Pages arrive newest first. A repeated cursor or failed page rejects the whole load. */
  async read(binding: ChatBinding, threadId: string, signal?: AbortSignal) {
    const view = binding.page.view;
    const listed = this.listings.get(binding)?.rows.get(threadId);
    if (binding.provider !== 'codex' || !nativeId(threadId) || (!listed && threadId !== binding.sessionId && threadId !== binding.resumeId)) return;
    const pages: Data[][] = [];
    const seen = new Set<string>();
    let cursor: string | null = null;
    let archived = !!listed?.archived;
    let busy = false;
    let title = listed?.name ?? '';
    do {
      if (signal?.aborted || pages.length >= maxTranscriptPages) return;
      const page = await this.page(binding, threadId, cursor);
      if (signal?.aborted || binding.page.view !== view || !evidenceOwner(view) || (page.cursor && seen.has(page.cursor))) return;
      archived ||= page.thread.archived;
      busy ||= page.busy;
      title ||= page.thread.name;
      pages.push(page.rows);
      cursor = page.cursor;
      if (cursor) seen.add(cursor);
    } while (cursor);
    const unique = new Map<unknown, Data>();
    for (const rows of pages.reverse()) {
      for (const row of rows) {
        const uuid = isRecord(row.raw) ? row.raw.uuid : undefined;
        unique.set(typeof uuid === 'string' && uuid ? uuid : row, row);
      }
    }
    return { rows: [...unique.values()], title, archived, busy };
  }
}
