import type { DaemonPacket } from './DaemonPool';
import { isRecord } from './fileUndoPlan';
import { isValidSessionId } from './historyEntrypoint';

function payload(line: string): unknown {
  try { return JSON.parse(line.slice(line.indexOf(' ') + 1)); } catch { return; }
}

const failure = 'CLI request failed. Check the selected model, login and permissions before retrying.';

/** The one-shot adapters emit MESSAGE_START before starting their child. Wait for
 * actual CLI evidence there. DSH and ZCode announce the session before start. */
export class CliStream {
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
    if (ok) this.accept();
    this.deliver({ id: this.id, done: true, success: ok, cancelled, error: ok ? undefined : failure });
  }
}

function normalizeMarker(tag: string, line: string) {
  const data = payload(line);
  if (tag === '[CONTENT_DELTA]' || tag === '[THINKING_DELTA]') return typeof data === 'string' ? line : undefined;
  if (!isRecord(data)) return;
  if (tag === '[USAGE]') return line;
  if (tag === '[TOOL_RESULT]' && data.type === 'tool_result' && typeof data.tool_use_id === 'string') {
    return '[MESSAGE] ' + JSON.stringify({ type: 'user', message: { content: [data] } });
  }
  if (tag === '[RESULT]' && isRecord(data.usage)) {
    return '[MESSAGE] ' + JSON.stringify({ type: 'result', usage: data.usage, total_cost_usd: data.total_cost_usd });
  }
  if (tag === '[MESSAGE]' && (data.type === 'assistant' || data.type === 'user') && isRecord(data.message)) {
    return line;
  }
}
