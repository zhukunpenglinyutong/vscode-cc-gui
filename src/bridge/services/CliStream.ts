import type { DaemonPacket } from './DaemonPool';
import { isRecord } from './fileUndoPlan';
import { mergeMeasurement } from './UsageStatisticsService';
import { isValidSessionId } from './historyEntrypoint';

function payload(line: string): unknown {
  try { return JSON.parse(line.slice(line.indexOf(' ') + 1)); } catch { return; }
}

const failure = 'CLI request failed. Check the selected model, login and permissions before retrying.';

/** The one-shot adapters emit MESSAGE_START before starting their child. Wait for
 * actual CLI evidence there. DSH and ZCode announce the session before start. */
export class CliStream {
  private readonly usage = new CliTurnUsage();
  private failed = false;
  private started = false;
  private accepted = false;
  private ended = false;
  private finished = false;
  sessionId = '';

  constructor(
    private readonly id: string,
    private readonly daemon: boolean,
    private readonly deliver: (packet: DaemonPacket) => void,
    private readonly provider?: string,
  ) {}

  private accept() {
    if (this.accepted || this.failed) return;
    this.accepted = true;
    this.deliver({ id: this.id, type: 'accepted' });
    if (this.sessionId) this.line('[SESSION_ID] ' + this.sessionId);
  }

  private line(line: string) {
    this.deliver({ id: this.id, line });
  }

  read(line: string) {
    if (this.finished) return;
    const tag = line.split(' ', 1)[0];
    if (tag === '[SEND_ERROR]' || tag === '[ERROR]') this.failed = true;
    if (this.failed || this.ended) return;
    if (tag === '[MESSAGE_START]') {
      this.started = true;
      if (this.daemon) this.accept();
      return;
    }
    if (tag === '[SESSION_ID]') {
      const id = line.slice(13).trim();
      if (!isValidSessionId(id) || (this.sessionId && this.sessionId !== id)) this.failed = true;
      else if (!this.sessionId) {
        this.sessionId = id;
        if (this.accepted) this.line(line);
      }
      return;
    }
    if (!this.started) return;
    if (tag === '[CLI_ACCEPTED]') return this.accept();
    if (tag === '[STREAM_END]' || tag === '[MESSAGE_END]') {
      this.ended = true;
      return;
    }
    if (tag === '[STREAM_HEARTBEAT]' || tag === '[BLOCK_RESET]') {
      if (this.accepted) this.line(line);
      return;
    }
    if (this.provider === 'gemini' && (tag === '[CONTEXT_USAGE]' || tag === '[USAGE]')) {
      const data = payload(line);
      if (isRecord(data) && data.contextSnapshot !== false) {
        const used = tag === '[CONTEXT_USAGE]' ? data.used : data.input_tokens;
        const size = data.size;
        if (typeof used === 'number' && Number.isSafeInteger(used) && used > 0
          && (tag !== '[CONTEXT_USAGE]' || (typeof size === 'number' && Number.isSafeInteger(size) && size > 0))) {
          this.line('[CONTEXT_USAGE] ' + JSON.stringify({ used, size }));
        }
      }
    }
    if (tag === '[USAGE]' || tag === '[RESULT]') {
      this.usage.read(tag, payload(line));
      return;
    }
    const normalized = normalizeMarker(tag, line);
    if (normalized) {
      this.accept();
      this.line(normalized);
    }
  }

  done(success: boolean, cancelled = false) {
    if (this.finished) return;
    this.finished = true;
    const ok = success && !this.failed && this.ended;
    if (ok) {
      this.accept();
      const result = this.usage.result();
      if (result) this.line('[MESSAGE] ' + JSON.stringify(result));
    }
    this.deliver({ id: this.id, done: true, success: ok, cancelled, error: ok ? undefined : failure });
  }
}

function normalizeMarker(tag: string, line: string) {
  const data = payload(line);
  if (tag === '[CONTENT_DELTA]' || tag === '[THINKING_DELTA]') return typeof data === 'string' ? line : undefined;
  if (!isRecord(data)) return;
  if (tag === '[TOOL_RESULT]' && data.type === 'tool_result' && typeof data.tool_use_id === 'string') {
    return '[MESSAGE] ' + JSON.stringify({ type: 'user', message: { content: [data] } });
  }
  if (tag === '[MESSAGE]' && (data.type === 'assistant' || data.type === 'user') && isRecord(data.message)) {
    return line;
  }
}

// Mirrors upstream TurnUsageAccumulator. Pi uses camelCase. Grok has a
// whole-turn RESULT in addition to its usage snapshots. Quotas never enter here.
class CliTurnUsage {
  private readonly totals: Record<string, number> = {};
  private cost?: number;
  private whole?: Record<string, unknown>;

  read(tag: string, data: unknown) {
    if (!isRecord(data)) return;
    if (tag === '[RESULT]') {
      if (isRecord(data.usage) && mergeMeasurement(undefined, data.usage, data.total_cost_usd)) {
        this.whole = { type: 'result', usage: data.usage, total_cost_usd: data.total_cost_usd };
      }
      return;
    }
    const usage = {
      input_tokens: data.input_tokens ?? data.input,
      output_tokens: data.output_tokens ?? data.output,
      cache_read_input_tokens: data.cache_read_input_tokens ?? data.cacheRead,
      cache_creation_input_tokens: data.cache_creation_input_tokens ?? data.cacheWrite,
    };
    const cost = data.cost_usd ?? (isRecord(data.cost) ? data.cost.total : undefined);
    const step = mergeMeasurement(undefined, usage, cost);
    if (!step) return;
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value === 'number') this.totals[key] = (this.totals[key] ?? 0) + value;
    }
    if (step.costOverride !== undefined) this.cost = (this.cost ?? 0) + step.costOverride;
  }

  result() {
    if (this.whole) return this.whole;
    if (mergeMeasurement(undefined, this.totals, this.cost)) {
      return { type: 'result', usage: this.totals, total_cost_usd: this.cost };
    }
  }
}
