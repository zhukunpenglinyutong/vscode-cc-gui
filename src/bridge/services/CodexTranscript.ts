import type { ChatBinding } from './ChatSessions';
import { callWindowArgs } from '../handlers/helpers';
import { userRow } from './ClaudeStreamTranscript';
import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;

/** Native deltas are already projected by app-server into cumulative [MESSAGE]
 * snapshots. Replace the same item, even if its corrected text is shorter. */
export class CodexTranscript {
  private rows: Data[] = [];
  private readonly items = new Map<string, number>();
  private active?: string;
  private bufferedFrom?: number;
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly binding: ChatBinding, private readonly sequence: () => number) {}

  private post(name: string, ...args: unknown[]) {
    callWindowArgs(this.binding.page.view, name, args);
  }

  load(rows: Data[], token?: string, startup = false) {
    this.rows = [...rows];
    const { sessionId, title } = this.binding;
    if (!startup) {
      this.post('sessionTransitionStarted', sessionId, title ?? '', token);
      this.post('clearMessages', this.sequence(), token);
    }
    this.post('setSessionId', sessionId, token);
    this.snapshot();
    this.post('historyLoadComplete', rows.length, token);
  }

  restore() {
    if (this.binding.sessionId) this.post('setSessionId', this.binding.sessionId);
    if (this.active) this.post('onStreamStart', 'replay', '', undefined, this.active);
    this.snapshot();
  }

  has(id: unknown) {
    return typeof id === 'string' && this.rows.some(row => isRecord(row.raw) && row.raw.clientMessageId === id);
  }

  start(id: string, prompt?: Data) {
    if (this.active) return;
    this.active = id;
    this.items.clear();
    if (prompt) this.rows.push(userRow(prompt));
    this.bufferedFrom = prompt?.streaming === false ? this.rows.length : undefined;
    this.snapshot();
    this.post('onStreamStart', 'live', '', undefined, id);
  }

  private snapshot(sequence = this.sequence()) {
    this.dispose();
    const visible = this.bufferedFrom === undefined ? this.rows : this.rows.slice(0, this.bufferedFrom);
    this.post('updateMessages', JSON.stringify(visible), sequence);
  }

  dispose() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  line(line: string, thread: string, turn?: string) {
    if (!this.active || !line.startsWith('[MESSAGE] ')) return;
    let raw: unknown;
    try { raw = JSON.parse(line.slice(10)); } catch { return; }
    if (!isRecord(raw) || !isRecord(raw.message) || !Array.isArray(raw.message.content)) return;
    if (raw.type !== 'assistant' && raw.type !== 'user' && raw.type !== 'system') return;
    if (raw.codexThreadId && raw.codexThreadId !== thread || raw.codexTurnId && raw.codexTurnId !== turn) return;
    const blocks = raw.message.content.filter(isRecord);
    if (raw.type === 'user' && !blocks.some(b => b.type === 'tool_result') && !raw.isCompactSummary) return;
    const key = raw.codexItemId ?? raw.uuid ?? blocks[0]?.id;
    if (typeof key !== 'string' || !key) return;
    const position = this.items.get(key) ?? this.rows.length;
    const prior = this.rows[position];
    if (isRecord(prior?.raw) && prior.raw.codexAuthoritative && !raw.codexAuthoritative) return;
    const content = blocks.map(b => typeof b.text === 'string' ? b.text : '').join('');
    this.items.set(key, position);
    this.rows[position] = { type: raw.type, content, raw, timestamp: prior?.timestamp ?? new Date().toISOString() };
    // Keep approvals live, but defer the transcript until the native turn finishes.
    if (this.bufferedFrom !== undefined) return;
    this.timer ??= setTimeout(() => this.snapshot(), 32);
  }

  finish(error?: string) {
    if (!this.active) return;
    if (error) this.rows.push({type:'error',content:error,raw:{},timestamp:new Date().toISOString()});
    this.active = undefined;
    this.bufferedFrom = undefined;
    const seq = this.sequence();
    this.post('onStreamEnd', seq);
    this.snapshot(seq);
  }
}
