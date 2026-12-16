import type { Memento } from 'vscode';
import { isValidSessionId, sanitizeProjectPath } from './historyEntrypoint';

const CACHE_KEY = 'ccg.codexHistoryCache';
const PREFIX = 'v2:';
interface Entry {
  messages: unknown[];
  updatedAt?: string;
  provider?: 'codex';
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isEntry(value: unknown): value is Entry {
  return record(value) && Array.isArray(value.messages)
    && (value.updatedAt === undefined || typeof value.updatedAt === 'string')
    && (value.provider === undefined || value.provider === 'codex');
}

/** One snapshot per operation. Old project keys collapse e.g. a_b and a-b, so they are read-only. */
export class CodexHistoryCache {
  private readonly cache: Record<string, unknown>;
  private readonly readable: boolean;
  private readonly prefix: string;
  private readonly legacy: string;
  private readonly hiddenKey: string;
  private readonly hidden: Set<string>;

  constructor(private readonly storage: Memento, workspace: string) {
    const value = storage.get<unknown>(CACHE_KEY);
    this.readable = value === undefined || record(value);
    this.cache = record(value) ? { ...value } : {};
    this.prefix = PREFIX + encodeURIComponent(workspace) + '::';
    this.legacy = workspace ? sanitizeProjectPath(workspace) + '::' : '';
    this.hiddenKey = 'ccg.codexHiddenLegacy.' + this.prefix;
    const hidden = storage.get<unknown>(this.hiddenKey);
    this.hidden = new Set(Array.isArray(hidden) ? hidden.filter(isValidSessionId) : []);
  }

  getScoped(id: string): Entry | undefined {
    if (!isValidSessionId(id)) return;
    const current = this.cache[this.prefix + id];
    return isEntry(current) ? current : undefined;
  }

  get(id: string): Entry | undefined {
    if (!isValidSessionId(id)) return;
    const current = this.getScoped(id);
    if (current) return current;
    const previous = this.cache[this.legacy + id];
    return !this.hidden.has(id) && isEntry(previous) ? previous : undefined;
  }

  entries(): Map<string, Entry> {
    const result = new Map<string, Entry>();
    for (const key of Object.keys(this.cache)) {
      const prefix = key.startsWith(this.prefix) ? this.prefix : this.legacy;
      if (!key.startsWith(prefix)) continue;
      const id = key.slice(prefix.length);
      const entry = this.get(id);
      if (entry) result.set(id, entry);
    }
    return result;
  }

  async append(id: string, message: { timestamp: string }): Promise<void> {
    if (!this.readable) throw new Error('Invalid Codex history cache');
    if (!isValidSessionId(id)) return;
    const key = this.prefix + id;
    const previous = this.cache[key];
    if (previous !== undefined && !isEntry(previous)) throw new Error('Invalid session cache');
    this.cache[key] = {
      messages: [...(previous?.messages ?? []), message].slice(-400),
      updatedAt: message.timestamp, provider: 'codex',
    };
    const recent = Object.entries(this.cache)
      .filter((pair): pair is [string, Entry] => pair[0].startsWith(PREFIX) && isEntry(pair[1]))
      .sort((a, b) => Date.parse(b[1].updatedAt ?? '') - Date.parse(a[1].updatedAt ?? ''));
    for (const [oldest] of recent.slice(200)) delete this.cache[oldest];
    await this.storage.update(CACHE_KEY, this.cache);
  }

  async remove(ids: string[]): Promise<void> {
    if (!this.readable) throw new Error('Invalid Codex history cache');
    const hiddenBefore = this.hidden.size;
    let changed = false;
    for (const id of ids) {
      if (!isValidSessionId(id)) continue;
      const key = this.prefix + id;
      if (isEntry(this.cache[key])) {
        delete this.cache[key];
        changed = true;
      }
      // A later reload must not resurrect this ID from an ambiguous legacy record.
      if (isEntry(this.cache[this.legacy + id])) this.hidden.add(id);
    }
    const changes: Thenable<void>[] = [];
    if (this.hidden.size !== hiddenBefore) changes.push(this.storage.update(this.hiddenKey, [...this.hidden]));
    if (changed) changes.push(this.storage.update(CACHE_KEY, this.cache));
    await Promise.all(changes);
  }
}
