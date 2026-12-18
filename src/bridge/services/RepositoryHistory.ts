import { randomUUID } from 'crypto';
import { closeSync, constants, fstatSync, openSync, promises, readSync, readdirSync, realpathSync } from 'fs';
import { join } from 'path';
import type { Webview } from 'vscode';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import type { CodexHistory } from './CodexHistory';
import { claudeHistoryRows } from './ClaudeHistoryRows';
import { requestObject } from './chatRequest';
import { isRecord } from './fileUndoPlan';
import { repositoryMatcher } from './GitRepository';
import { captureListedFile, matchesHistoryIdentity, type ListedFile } from './historyDeletionFile';
import { isValidSessionId, sanitizeProjectPath } from './historyEntrypoint';
import { evidenceOwner } from './PageChannel';

type ClaudeEntry = {
  provider: 'claude'; sessionId: string; cwd: string; title: string;
  lastTimestamp: string; requiresCwdConfirmation: true; target: ListedFile;
};

type Continuation = {
  key: string; cursor: string; target: object; visited: Set<string>;
};

function textOf(message: unknown) {
  if (!isRecord(message)) return '';
  const { content } = message;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.flatMap(block => isRecord(block) && block.type === 'text'
    && typeof block.text === 'string' ? [block.text] : []).join('\n');
}

// During discovery only inspect bounded native headers. A filename, saved
// preference, or occurrence of a project path inside a prompt is not evidence.
function inspect(root: string, directory: string, id: string, match: (value: unknown) => string | undefined,
  buffer: Buffer): ClaudeEntry | undefined {
  const target = captureListedFile(root, join(root, directory, id + '.jsonl'));
  if (!target) return;
  const fd = openSync(target.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) return;
    const length = readSync(fd, buffer, 0, buffer.length, 0);
    const lines = buffer.toString('utf8', 0, length).split('\n');
    if (stat.size > length) lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      const row: unknown = JSON.parse(line);
      if (!isRecord(row) || row.isSidechain || row.parent_tool_use_id) return;
      if (row.sessionId !== undefined && row.sessionId !== id) return;
      if (row.sessionId !== id || typeof row.cwd !== 'string') continue;
      if (directory !== sanitizeProjectPath(row.cwd)) return;
      const cwd = match(row.cwd);
      if (!cwd || cwd !== row.cwd || captureListedFile(root, target.file)?.version !== target.version) return;
      const title = row.type === 'user' && !row.isMeta ? textOf(row.message).trim().slice(0, 200) : '';
      return { provider: 'claude', sessionId: id, title: title || id, cwd, requiresCwdConfirmation: true,
        lastTimestamp: stat.mtime.toISOString(), target };
    }
  } finally {
    closeSync(fd);
  }
}

function* candidates(root: string, workspace: string) {
  const current = sanitizeProjectPath(workspace);
  for (const dir of readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.name === current || !/^[\w-]+$/.test(dir.name)) continue;
    try {
      const path = join(root, dir.name);
      if (realpathSync(path) !== path) continue;
      for (const file of readdirSync(path, { withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
        const id = file.name.slice(0, -6);
        if (id.length <= 256 && isValidSessionId(id)) yield { directory: dir.name, id };
      }
    } catch {
      // An unrelated unreadable project has no bearing on this list.
    }
  }
}

async function claudePage(entry: ClaudeEntry, cursor: string | null) {
  const { target, sessionId, cwd } = entry;
  const unchanged = () => captureListedFile(target.root, target.file)?.version === target.version;
  if (!unchanged()) return;
  const content = await promises.readFile(target.file, 'utf8');
  if (!unchanged()) return;
  const entries: unknown[] = content.split('\n').filter(line => line.trim()).map(line => JSON.parse(line));
  if (!matchesHistoryIdentity(entries, 'claude', sessionId, cwd)) return;
  const messages = [];
  for (const { source, compact } of claudeHistoryRows(entries, sessionId)) {
    if (!isRecord(source) || (source.type !== 'user' && source.type !== 'assistant')) continue;
    const text = compact?.content ?? textOf(source.message);
    if (typeof text === 'string' && text.trim()) messages.push({ type: source.type, content: text });
  }
  const end = cursor === null ? messages.length : Number(cursor);
  const start = Math.max(0, end - 100);
  return { rows: messages.slice(start, end), cursor: start > 0 ? String(start) : null };
}

/** Separate page-local evidence for text-only reads. No binding is ever
 * replaced, and native paths, tool results and attachment data stay in the host. */
export class RepositoryHistory {
  private readonly listings = new WeakMap<Webview, { rows: Map<string, ClaudeEntry>; remote: string }>();
  private readonly continuations = new WeakMap<Webview, Continuation>();
  private readonly pending = new WeakMap<Webview, object>();

  constructor(private readonly enabled: () => boolean, private readonly projects: () => string) {}

  discover(webview: Webview, workspace: string, localIds: Set<string>) {
    const rows = new Map<string, ClaudeEntry>();
    this.listings.delete(webview);
    const match = this.enabled() && repositoryMatcher(workspace);
    if (!match) return [];
    this.listings.set(webview, { rows, remote: match.remote });
    const root = this.projects();
    const buffer = Buffer.allocUnsafe(65536);
    try {
      for (const { directory, id } of candidates(root, workspace)) {
        if (localIds.has(id)) continue;
        try {
          const row = inspect(root, directory, id, match, buffer);
          if (!row) continue;
          if (rows.has(id)) {
            rows.delete(id);
            localIds.add(id);
          } else rows.set(id, row);
        } catch {
          // Omit corrupt or changing candidates without exposing their content.
        }
      }
    } catch {
      // Discovery is optional. Preserve current-project sessions on a scan failure.
    }
    return [...rows.values()].map(({ target: _target, ...row }) => row);
  }

  async preview(message: BridgeMessage, binding: ChatBinding, codex: CodexHistory) {
    const { webview, content } = message;
    const data = requestObject(content);
    if (!data || data.provider !== binding.provider || !this.enabled()) return false;
    const { sessionId, provider, requestId, cwd, cursor } = data;
    if (typeof requestId !== 'string' || !isValidSessionId(requestId) || requestId.length > 256
      || typeof sessionId !== 'string' || !isValidSessionId(sessionId) || typeof cwd !== 'string') return false;
    const listing = provider === 'claude' ? this.listings.get(webview) : undefined;
    const claude = listing?.rows.get(sessionId);
    const target = claude ?? (provider === 'codex' && codex.related(binding, sessionId));
    if (!target || cwd !== target.cwd) return false;
    const valid = () => {
      if (binding.page.view !== webview || !evidenceOwner(webview) || !this.enabled()) return false;
      const match = repositoryMatcher(binding.cwd);
      if (!match || match(cwd) !== cwd) return false;
      return !claude || this.listings.get(webview) === listing && claude.target.root === this.projects()
        && match.remote === listing?.remote;
    };
    if (!valid()) return false;
    const prior = cursor == null ? undefined : this.continuations.get(webview);
    if (cursor != null && (!prior || prior.target !== target || cursor !== prior.key)) return false;
    const request = {};
    this.pending.set(webview, request);
    try {
      const native = prior?.cursor ?? null;
      const page = await (claude ? claudePage(claude, native) : codex.repositoryPage(binding, sessionId, native));
      if (!page || this.pending.get(webview) !== request || !valid()) return false;
      const visited = new Set(prior?.visited);
      const next = page.cursor;
      const key = next ? randomUUID() : null;
      if (next && key) {
        if (visited.has(next)) return false;
        visited.add(next);
        this.continuations.set(webview, { key, cursor: next, target, visited });
      } else this.continuations.delete(webview);
      const rows = page.rows.flatMap(({ type, content }) => (type === 'user' || type === 'assistant')
        && typeof content === 'string' && content.trim() ? [{ type, content }] : []);
      await webview.postMessage({ type: 'repository_history_page', provider, sessionId, requestId, cwd, rows, cursor: key });
      return true;
    } catch {
      return false;
    } finally {
      if (this.pending.get(webview) === request) this.pending.delete(webview);
    }
  }
}
