import { randomUUID } from 'crypto';
import { isCliOnlyProvider } from '../../cli/cliTools';
import { callWindowArgs, callWindowFunction } from '../handlers/helpers';
import type { ChatBinding, ChatSessions } from './ChatSessions';
import type { DaemonPacket, DaemonPool } from './DaemonPool';
import { ClaudeSteer, claudeTarget, type WriteControl } from './ClaudeSteer';
import { ClaudeStreamTranscript, compactRow, userRow } from './ClaudeStreamTranscript';
import { isRecord } from './fileUndoPlan';
import { mergeMeasurement, type TurnMeasurement } from './UsageStatisticsService';
import type { MeterSource } from './ContextMeter';

interface Effects {
  write: WriteControl;
  control: DaemonPool['control'];
  idle(binding: ChatBinding): void;
  measure(id: string, value: TurnMeasurement, source: MeterSource): void;
  context(binding: ChatBinding, used:number, max?:number): void;
  observe(binding: ChatBinding, id: string, message: unknown): void;
  quota(info: unknown): void;
  suppressNotification(id: string): void;
}

interface Conversation {
  transcript: ClaudeStreamTranscript;
  steer: ClaudeSteer;
  pending?: { id: string; prompt: ReturnType<typeof userRow> };
  active?: string;
  usage?: TurnMeasurement;
  context?: { used:number; size?:number };
  stopping?: string;
}

function parse(text: string): unknown {
  try { return JSON.parse(text); } catch { return undefined; }
}

function callback(binding: ChatBinding, name: string, ...args: unknown[]) {
  callWindowArgs(binding.page.view, name, args);
}

/** The daemon owns normalized deltas. The host keeps a transcript for v0.7
 * structural snapshots, including when a Webview has no ready JS realm. */
export class ClaudeStream {
  private readonly conversations = new WeakMap<ChatBinding, Conversation>();
  private sequence = 0;
  nextSequence() { return ++this.sequence; }

  constructor(private readonly sessions: ChatSessions, private readonly effects: Effects) {}

  private get(binding: ChatBinding) {
    let state = this.conversations.get(binding);
    if (!state) {
      const transcript = new ClaudeStreamTranscript();
      const steer = new ClaudeSteer(binding, transcript, this.effects.write, () => this.snapshot(binding, transcript));
      state = { transcript, steer };
      this.conversations.set(binding, state);
    }
    return state;
  }

  private snapshot(binding: ChatBinding, transcript: ClaudeStreamTranscript, sequence = ++this.sequence) {
    callback(binding, 'updateMessages', transcript.snapshot(), sequence);
  }

  load(binding: ChatBinding, messages: unknown, token?: string, startup = false) {
    const { transcript } = this.get(binding);
    if (!transcript.load(messages)) return false;
    if (!startup) {
      callback(binding, 'sessionTransitionStarted', binding.sessionId, binding.title ?? '', token);
      callback(binding, 'clearMessages', ++this.sequence, token);
    }
    callback(binding, 'setSessionId', binding.sessionId, token);
    this.snapshot(binding, transcript);
    callback(binding, 'historyLoadComplete', transcript.length, token);
    return true;
  }

  restore(binding: ChatBinding) {
    const state = this.get(binding);
    const { active, transcript } = state;
    if (binding.sessionId) callback(binding, 'setSessionId', binding.sessionId);
    const sequence = ++this.sequence;
    if (active) callback(binding, 'onStreamStart', 'replay', transcript.baseline(), sequence, active);
    if (transcript.length) this.snapshot(binding, transcript, sequence);
    state.steer.restore();
    if (state.context) this.effects.context(binding, state.context.used, state.context.size);
    if (binding.followUpId) this.reportFollowUp(binding, state);
  }

  hasPrompt(binding: ChatBinding, clientMessageId: unknown) {
    return typeof clientMessageId === 'string' && !!clientMessageId
      && !!this.conversations.get(binding)?.transcript.hasPrompt(clientMessageId);
  }

  prepare(binding: ChatBinding, id: string, params: Record<string, unknown>) {
    this.get(binding).pending = { id, prompt: userRow(params) };
  }

  accept(binding: ChatBinding, id: string) {
    const state = this.get(binding);
    if (state.pending?.id !== id) return;
    state.transcript.begin(state.pending.prompt);
    state.pending = undefined;
    state.active = id;
    state.usage = undefined;
    state.context = undefined;
    this.snapshot(binding, state.transcript);
    callback(binding, 'onStreamStart', 'live', '', undefined, id);
  }

  abandon(binding: ChatBinding, id: string) {
    const state = this.conversations.get(binding);
    if (state?.pending?.id !== id) return;
    state.pending = undefined;
    // Reload may already have restored this pending turn via PageChannel.
    callback(binding, 'showLoading', false);
    binding.page.view.postMessage({ type: 'turn_changed', turnId: binding.followUpId });
  }

  finish(binding: ChatBinding, id: string, failure?: string) {
    const state = this.get(binding);
    if (state.active !== id) return;
    state.steer.finish();
    state.transcript.finish(failure);
    state.active = undefined;
    // A terminal may overtake React's deferred structural update. Deliver the
    // complete final snapshot after end, with the same accepted revision.
    const sequence = ++this.sequence;
    callback(binding, 'onStreamEnd', sequence, id);
    this.snapshot(binding, state.transcript, sequence);
    binding.page.view.postMessage({ type: 'turn_changed', turnId: binding.followUpId });
    return state.transcript.text;
  }

  private delta(binding: ChatBinding, state: Conversation, kind: 'text' | 'thinking', value: unknown) {
    if (typeof value !== 'string') return;
    const delta = state.transcript.delta(kind, value);
    if (delta) callback(binding, kind === 'text' ? 'onContentDelta' : 'onThinkingDelta', delta);
  }

  private measure(state: Conversation, id: string, usage: unknown, source: MeterSource, cost?: unknown) {
    const value = mergeMeasurement(state.usage, usage, cost);
    if (value) {
      state.usage = value;
      this.effects.measure(id, value, state.context ? false : source);
    }
  }

  private message(binding: ChatBinding, state: Conversation, id: string, raw: unknown) {
    if (!isRecord(raw) || raw.parent_tool_use_id || raw.isSidechain === true) return;
    const { transcript } = state;
    const compact = compactRow(raw);
    if (compact) {
      const action = transcript.compact(compact);
      if (action === 'cut') callback(binding, 'onCompactionBoundary');
      if (action) this.snapshot(binding, transcript);
      return;
    }
    if (raw.type === 'assistant' || raw.type === 'user') {
      this.effects.observe(binding, id, raw);
      if (raw.type === 'assistant' && isRecord(raw.message)) {
        const { model, usage, content } = raw.message;
        const request = this.sessions.request(id);
        if (request && typeof model === 'string' && model) request.model = model;
        this.measure(state, id, usage, 'sample');
        if (Array.isArray(content) && content.some(b => isRecord(b)
          && b.type === 'tool_use' && b.name === 'AskUserQuestion')) this.effects.suppressNotification(id);
      }
      if (raw.type === 'assistant' ? transcript.assistantMessage(raw) : transcript.userMessage(raw)) {
        this.snapshot(binding, transcript);
      }
    } else if (raw.type === 'result') {
      this.measure(state, id, raw.usage, 'result', raw.total_cost_usd);
      if (!transcript.text && !raw.is_error) this.delta(binding, state, 'text', raw.result);
      const cost = isCliOnlyProvider(binding.provider) ? raw.total_cost_usd : undefined;
      transcript.result(raw.duration_ms, mergeMeasurement(undefined, raw.usage, cost));
    } else if (raw.type === 'system' && typeof raw.subtype === 'string'
        && (raw.subtype.startsWith('task_') || raw.subtype === 'background_tasks_changed')) {
      callWindowFunction(binding.page.view, 'onTaskEvent', raw);
    } else if (binding.provider === 'claude' && raw.type === 'rate_limit_event' && isRecord(raw.rate_limit_info)) {
      this.effects.quota(raw.rate_limit_info);
    }
  }

  // Return false only for identity, errors and terminal markers the common
  // request lifecycle consumes. Never leak bare daemon diagnostics into chat.
  line(binding: ChatBinding, id: string, line: string) {
    const state = this.get(binding);
    if (state.active !== id) return true;
    const separator = line.indexOf(' ');
    const tag = separator < 0 ? line : line.slice(0, separator);
    const payload = line.slice(separator + 1);
    switch (tag) {
      case '[SESSION_ID]': case '[MODEL]': case '[ERROR]': case '[SEND_ERROR]':
      case '[STREAM_END]': case '[MESSAGE_END]': return false;
      case '[CONTENT_DELTA]': this.delta(binding, state, 'text', parse(payload)); break;
      case '[THINKING_DELTA]': this.delta(binding, state, 'thinking', parse(payload)); break;
      case '[BLOCK_RESET]':
        state.transcript.markBoundary();
        callback(binding, 'onBlockReset');
        break;
      case '[STREAM_HEARTBEAT]': callback(binding, 'onStreamingHeartbeat'); break;
      case '[CONTEXT_USAGE]': {
        const data = parse(payload);
        if (binding.provider !== 'gemini' || !isRecord(data) || typeof data.used !== 'number'
          || !Number.isSafeInteger(data.used) || data.used <= 0) break;
        const size = typeof data.size === 'number' && Number.isSafeInteger(data.size) && data.size > 0 ? data.size : undefined;
        state.context = { used:data.used, size };
        state.transcript.context(data.used, size);
        this.effects.context(binding, data.used, size);
        break;
      }
      case '[USAGE]': this.measure(state, id, parse(payload), 'sample'); break;
      case '[MESSAGE]': this.message(binding, state, id, parse(payload)); break;
    }
    return true;
  }

  private foreground(binding: ChatBinding, state: Conversation) {
    const { active } = state;
    if (!active || binding.cancelTransition || binding.followUpId || binding.provider !== 'claude') return;
    const request = this.sessions.request(active);
    if (request?.binding === binding && request.chat && request.phase === 'running') return active;
  }

  control(binding: ChatBinding, event: string, content: string, target?: string) {
    const state = this.get(binding);
    const turn = this.foreground(binding, state);
    if (event === 'steerCapabilitiesRequest') {
      if (turn !== target) return false;
      state.steer.query(turn);
      return true;
    }
    return state.steer.submit(content, turn === target ? turn : undefined);
  }

  private reportFollowUp(binding: ChatBinding, state: Conversation) {
    if (!state.active) binding.page.view.postMessage({ type: 'turn_changed', turnId: binding.followUpId });
    callback(binding, 'onClaudeFollowUpActivity', binding.sessionId, binding.followUpId ? 'true' : 'false');
  }

  private endFollowUp(binding: ChatBinding, state: Conversation, failed = false) {
    state.stopping = undefined;
    if (!binding.followUpId) return;
    binding.followUpId = undefined;
    state.transcript.nextFollowUp();
    this.reportFollowUp(binding, state);
    if (!this.sessions.ids(binding).length) this.effects.idle(binding);
    if (failed) callback(binding, 'addErrorMessage', 'Background connection lost. Check the session before retrying.');
  }

  async stopFollowUp(binding: ChatBinding, target?: string) {
    const state = this.get(binding);
    if (state.stopping || !target || target !== binding.followUpId || state.active) return false;
    state.stopping = target;
    const accepted = await this.effects.control(binding, {
      method: 'claude.abortTurn', id: randomUUID(), params: claudeTarget(binding),
    });
    // An activity-off event can precede the command receipt. Never end a
    // newer follow-up, even if the session itself has stayed open.
    if (state.stopping !== target || target !== binding.followUpId) return accepted;
    state.stopping = undefined;
    if (accepted) this.endFollowUp(binding, state);
    else callback(binding, 'addErrorMessage', 'Background stop failed. Check the session and retry.');
    return accepted;
  }

  /** Only invoked by the pool for the originating live child. Out-of-band
   * events have no request id, so verify the session and the binding epoch. */
  packet(binding: ChatBinding, packet: DaemonPacket) {
    if (this.sessions.get(binding.webview) !== binding || binding.provider !== 'claude') return false;
    const state = this.get(binding);
    if (packet.done) return state.steer.done(packet, this.foreground(binding, state));
    if (packet.type !== 'daemon') return false;
    const data = packet.details;
    if (!data || !binding.sessionId || data.sessionId !== binding.sessionId) return true;
    if (packet.event === 'title_generated') {
      // Unlike B, v0.7 never adds a request id to title_generated.
      if (packet.id && packet.id !== binding.titleRequest) return true;
      const title = typeof data.title === 'string' ? data.title.trim() : '';
      const owner = this.sessions.titleOwner(binding.titleRequest, binding.sessionId, title);
      if (owner) callWindowArgs(owner, 'updateSessionTitle', [binding.sessionId, title]);
      return true;
    }
    if (data.runtimeSessionEpoch !== claudeTarget(binding).runtimeSessionEpoch) return true;
    if (packet.event === 'steer_result') state.steer.receipt(data);
    if (packet.event === 'task_event' && isRecord(data.taskEvent)) {
      callWindowFunction(binding.page.view, 'onTaskEvent', data.taskEvent);
    }
    if (packet.event === 'inter_turn_message' && isRecord(data.message)
        && (!data.message.session_id || data.message.session_id === binding.sessionId)
        && state.transcript.interTurn(data.message)) {
      callWindowFunction(binding.page.view, 'onInterTurnMessage', { sessionId: binding.sessionId, message: data.message });
    }
    if (packet.event === 'claude_follow_up_activity' && typeof data.active === 'boolean') {
      if (!data.active) this.endFollowUp(binding, state);
      else if (!binding.followUpId) {
        binding.followUpId = randomUUID();
        this.reportFollowUp(binding, state);
      }
    }
    return true;
  }

  disconnect(binding: ChatBinding) {
    const state = this.conversations.get(binding);
    if (!state) return;
    state.steer.disconnect();
    this.endFollowUp(binding, state, true);
  }

  release(binding: ChatBinding) {
    const state = this.conversations.get(binding);
    if (!state) return;
    state.steer.dispose();
    state.stopping = undefined;
    binding.followUpId = undefined;
    this.conversations.delete(binding);
  }
}
