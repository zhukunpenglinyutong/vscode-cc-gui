import { randomUUID } from 'crypto';
import type { ChatBinding } from './ChatSessions';
import { isRecord } from './fileUndoPlan';
import { requestObject } from './chatRequest';
import { isHumanUserMessage } from './historyPrompt';

type Row = Record<string, unknown>;
const limit = 30;
const partSize = 64 * 1024;

/** The immutable prefix is never fed back to a runtime, undo ledger or live snapshot. */
export class HistoryTurns {
  private readonly starts: number[] = [];
  private readonly initial: number;
  private before: number;
  private offered?: { id: string; from: number };
  readonly recent: Row[];

  constructor(private readonly rows: Row[]) {
    rows.forEach((row, index) => {
      if (!isHumanUserMessage(row)) return;
      const raw = isRecord(row.raw) ? row.raw : {};
      if (typeof raw.uuid !== 'string' || !raw.uuid) row.raw = { ...raw, uuid: randomUUID() };
      this.starts.push(index);
    });
    this.before = this.initial = Math.max(0, this.starts.length - limit);
    this.recent = this.range(this.initial, this.starts.length);
  }

  private range(from: number, to: number) {
    return this.rows.slice(from ? this.starts[from] : 0, this.starts[to]);
  }

  private offer(binding: ChatBinding, from: number, to: number, count: number, mode: 'replace' | 'prepend') {
    const pageId = randomUUID();
    binding.history = undefined;
    this.offered = { id: pageId, from };
    return { provider: binding.provider, sessionId: binding.sessionId, pageId, mode,
      fromTurn: from, toTurn: to, totalTurns: this.starts.length, hasMore: from > 0, loadedMessageCount: count };
  }

  restore(binding: ChatBinding) {
    this.before = this.initial;
    const info = this.offer(binding, this.initial, this.starts.length, this.recent.length, 'replace');
    binding.page.view.postMessage({ type: 'history_window', info });
  }

  acknowledge(binding: ChatBinding, event: string, content: string) {
    const data = requestObject(content);
    if (!this.offered || data?.pageId !== this.offered.id || data.sessionId !== binding.sessionId
      || data.provider !== binding.provider) return false;
    if (event === 'history_dom_committed' && !binding.history) {
      binding.history = 'committed';
      return true;
    }
    if (event !== 'history_render_complete' || binding.history !== 'committed') return false;
    binding.history = 'rendered';
    this.before = this.offered.from;
    this.offered = undefined;
    return true;
  }

  earlier(binding: ChatBinding, content: string) {
    const input = requestObject(content);
    if (!input || input.sessionId !== binding.sessionId || input.provider !== binding.provider
      || input.beforeTurn !== this.before || !this.before || typeof input.requestId !== 'string'
      || !input.requestId || input.requestId.length > 128) return false;
    const from = Math.max(0, this.before - limit);
    const rows = this.range(from, this.before);
    const info = this.offer(binding, from, this.before, rows.length, 'prepend');
    const json = JSON.stringify(rows);
    const count = Math.ceil(json.length / partSize);
    for (let index = 0; index < count; ++index) {
      binding.page.view.postMessage({ type: 'history_part', info, requestId: input.requestId,
        index, count, chunk: json.slice(index * partSize, (index + 1) * partSize) });
    }
    return true;
  }
}
