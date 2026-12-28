import type { ChatBinding } from './ChatSessions';
import type { CodexSteer } from './CodexSteer';
import { callWindowArgs } from '../handlers/helpers';
import { userRow } from './ClaudeStreamTranscript';
import { mergeMeasurement } from './UsageStatisticsService';
import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;

/** Native deltas are already projected by app-server into cumulative [MESSAGE]
 * snapshots. Replace the same item, even if its corrected text is shorter. */
export class CodexTranscript {
  private rows: Data[] = [];
  private readonly items = new Map<string, number>();
  private active?: string;
  private measurements?: { id:string; usage?:Data; turnUsage?:Data };
  private lastAssistant?: Data;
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
    this.reportContext();
  }

  has(id: unknown) {
    return typeof id === 'string' && this.rows.some(row => isRecord(row.raw) && row.raw.clientMessageId === id);
  }

  start(id: string, prompt?: Data) {
    if (this.active) return;
    this.active = id;
    this.lastAssistant = undefined;
    if (this.measurements?.id !== id) this.measurements = undefined;
    this.items.clear();
    if (prompt) this.rows.push(userRow(prompt));
    this.bufferedFrom = prompt?.streaming === false ? this.rows.length : undefined;
    this.snapshot();
    this.post('onStreamStart', 'live', '', undefined, id);
    this.reportContext();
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

  private reportContext() {
    const snapshot = this.measurements?.usage;
    if (!snapshot) return;
    const { input_tokens:used, model_context_window:max } = snapshot;
    if (typeof used === 'number' && typeof max === 'number' && max > 0) {
      callWindowArgs(this.binding.page.view, 'onUsageUpdate',
        [JSON.stringify({ usedTokens:used, maxTokens:max, percentage:used * 100 / max })]);
    }
  }

  private attachUsage() {
    if (!this.measurements || !this.lastAssistant) return;
    const { usage, turnUsage } = this.measurements;
    if (usage) this.lastAssistant.usage = usage;
    if (turnUsage) this.lastAssistant.turnUsage = turnUsage;
  }

  // A token_count may precede turnStarted. Only the operation that received
  // it can consume it. A result is a turn total, never a context snapshot.
  private usage(raw: Data, id: string) {
    const info = isRecord(raw.payload) && raw.payload.type === 'token_count' && isRecord(raw.payload.info)
      ? raw.payload.info : undefined;
    const usage = mergeMeasurement(undefined, info ? info.last_token_usage : raw.usage);
    if (!usage || (!info && raw.type !== 'result')) return;
    if (this.measurements?.id !== id) this.measurements = { id };
    const counters = { input_tokens:usage.inputTokens, output_tokens:usage.outputTokens,
      cache_read_input_tokens:usage.cacheRead, cache_creation_input_tokens:usage.cacheWrite };
    if (info) {
      const max = info.model_context_window;
      this.measurements.usage = { ...counters, ...(typeof max === 'number' && Number.isSafeInteger(max)
        && max > 0 && { model_context_window:max }) };
    } else this.measurements.turnUsage = counters;
    if (this.active === id) {
      this.attachUsage();
      if (info) this.reportContext();
    }
  }

  line(line: string, thread: string, turn?: string, operation = this.active, steer?: CodexSteer) {
    if (!operation || (this.active && operation !== this.active) || !line.startsWith('[MESSAGE] ')) return;
    let raw: unknown;
    try { raw = JSON.parse(line.slice(10)); } catch { return; }
    if (!isRecord(raw) || (raw.session_id && raw.session_id !== thread)
      || (raw.codexThreadId && raw.codexThreadId !== thread) || (raw.codexTurnId && raw.codexTurnId !== turn)) return;
    if (raw.type === 'result' || raw.type === 'event_msg') return this.usage(raw, operation);
    if (!this.active || !isRecord(raw.message) || !Array.isArray(raw.message.content)) return;
    if (raw.type !== 'assistant' && raw.type !== 'user' && raw.type !== 'system') return;
    const inserted = raw.type === 'user' && raw.steered === true
      && typeof raw.steerId === 'string' && raw.clientMessageId === raw.steerId;
    // The native echo contains model context and temporary localImage paths.
    // Only the originating attempt can supply the user's displayable blocks.
    const blocks = inserted ? steer?.displayBlocks(raw.steerId, thread, turn) : raw.message.content.filter(isRecord);
    if (!blocks) return;
    if (inserted) raw.message = { role:'user', content:blocks };
    if (raw.type === 'user' && !inserted && !blocks.some(b => b.type === 'tool_result') && !raw.isCompactSummary) return;
    const key = raw.codexItemId ?? raw.uuid ?? blocks[0]?.id;
    if (typeof key !== 'string' || !key) return;
    const position = this.items.get(key) ?? this.rows.length;
    const prior = this.rows[position];
    if (isRecord(prior?.raw) && prior.raw.codexAuthoritative && !raw.codexAuthoritative) return;
    const content = blocks.map(b => typeof b.text === 'string' ? b.text : '').join('');
    this.items.set(key, position);
    this.rows[position] = { type: raw.type, content, raw, ...(inserted && { steered: true, steerId: raw.steerId }), timestamp: prior?.timestamp ?? new Date().toISOString() };
    if (raw.type === 'assistant' && !raw.isCompactSummary && (!prior || this.lastAssistant === prior.raw)) {
      if (this.lastAssistant) {
        delete this.lastAssistant.usage;
        delete this.lastAssistant.turnUsage;
      }
      this.lastAssistant = raw;
      this.attachUsage();
    }
    // Keep approvals live, but defer the transcript until the native turn finishes.
    if (this.bufferedFrom !== undefined) return;
    this.timer ??= setTimeout(() => this.snapshot(), 32);
  }

  finish(error?: string) {
    const id = this.active;
    if (!id) return;
    if (error) this.rows.push({type:'error',content:error,raw:{},timestamp:new Date().toISOString()});
    this.active = undefined;
    this.bufferedFrom = undefined;
    const seq = this.sequence();
    this.post('onStreamEnd', seq, id);
    this.snapshot(seq);
    return id;
  }
}
