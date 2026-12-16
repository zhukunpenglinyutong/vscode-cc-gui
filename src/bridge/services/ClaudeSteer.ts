import { randomUUID } from 'crypto';
import { callWindowFunction } from '../handlers/helpers';
import type { ChatBinding } from './ChatSessions';
import type { DaemonPacket } from './DaemonPool';
import { claudeAttachments } from './ClaudeRuntime';
import { isRecord } from './fileUndoPlan';
import { isValidSessionId } from './historyEntrypoint';
import { ClaudeStreamTranscript, userRow } from './ClaudeStreamTranscript';

type Data = Record<string, unknown>;
type Attempt = {
  id: string;
  turn: string;
  row: ReturnType<typeof userRow>;
  uuid?: string;
  timer?: NodeJS.Timeout;
};

export type WriteControl = (binding: ChatBinding, packet: { id: string; method: string; params: Data }) => boolean;

const maxAttempts = 64;

export function validSteerId(id: unknown): id is string {
  return typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(id);
}

const allowedReasons = new Set(['no_active_turn', 'session_mismatch', 'runtime_closed', 'unsupported_cli_version',
  'invalid_steer_id', 'invalid_session', 'attachment_limit', 'cancel_refused_disposed', 'deferred_to_next_turn',
  'aborted', 'cancelled', 'discarded', 'refused']);

function readPrompt(content: string) {
  try {
    const data: unknown = JSON.parse(content);
    if (isRecord(data)) return data;
  } catch {
    // A malformed payload has no safe attempt id to settle.
  }
}

export function claudeTarget(binding: ChatBinding) {
  return { sessionId: binding.sessionId, runtimeSessionEpoch: binding.panelId + '-' + binding.generation };
}

function refusal(data: Data, binding: ChatBinding) {
  if (!isValidSessionId(binding.sessionId)) return 'invalid_session';
  const { sessionId, runtimeSessionEpoch } = claudeTarget(binding);
  if ((data.sessionId !== undefined && data.sessionId !== '' && data.sessionId !== sessionId)
      || (data.runtimeSessionEpoch !== undefined && data.runtimeSessionEpoch !== ''
        && data.runtimeSessionEpoch !== runtimeSessionEpoch)) return 'session_mismatch';
  if (typeof data.text !== 'string' || data.text.length > 200000) return 'message_too_large';
  if (data.attachments !== undefined) {
    if (!Array.isArray(data.attachments) || data.attachments.length > 10) return 'attachment_limit';
    const attachments = claudeAttachments(data.attachments);
    if (!attachments) return 'attachment_limit';
    data.attachments = attachments;
  }
  if (!data.text.trim() && !data.attachments) return 'invalid_steer_id';
}

/** A control completion acknowledges injection only. A distinct steer_result
 * settles delivery. Neither a transport timeout nor a lost process authorizes
 * retrying the prompt automatically. */
export class ClaudeSteer {
  private readonly pending = new Map<string, Attempt>();
  private readonly used = new Set<string>();
  private readonly receipts = new Map<string, Data>();
  private probe?: { id: string; turn: string; timer: NodeJS.Timeout };
  private capableTurn?: string;

  constructor(
    private readonly binding: ChatBinding,
    private readonly transcript: ClaudeStreamTranscript,
    private readonly write: WriteControl,
    private readonly refresh: () => void,
  ) {}

  private capability(turn?: string) {
    clearTimeout(this.probe?.timer);
    this.probe = undefined;
    this.capableTurn = turn;
    callWindowFunction(this.binding.page.view, 'onSteerCapabilities', {
      sessionId: this.binding.sessionId, steer: !!turn,
    });
  }

  query(turn?: string) {
    clearTimeout(this.probe?.timer);
    this.capableTurn = undefined;
    if (!turn) return this.capability();
    const id = randomUUID();
    const timer = setTimeout(() => this.capability(), 5000);
    timer.unref();
    this.probe = { id, turn, timer };
    if (!this.write(this.binding, { id, method: 'claude.getCapabilities', params: claudeTarget(this.binding) })) {
      this.capability();
    }
  }

  private notify(steerId: string, status: string, details: Data = {}) {
    const receipt = { sessionId: this.binding.sessionId, steerId, status, ...details };
    if (status !== 'accepted') {
      this.receipts.set(steerId, receipt);
      // Keep the same recovery window as registerCallbacks/steerCallbacks.ts.
      if (this.receipts.size > maxAttempts) {
        const first = this.receipts.keys().next().value;
        if (first !== undefined) this.receipts.delete(first);
      }
    }
    callWindowFunction(this.binding.page.view, 'onSteerReceipt', receipt);
  }

  restore() {
    for (const receipt of this.receipts.values()) {
      callWindowFunction(this.binding.page.view, 'onSteerReceipt', receipt);
    }
  }

  private reserveAttempt() {
    if (this.pending.size < maxAttempts) return true;
    // Keep visible, unconfirmed rows intact if their late-receipt window
    // closes. Never evict an attempt still awaiting a first response.
    for (const [id, attempt] of this.pending) {
      if (attempt.row.steerUnconfirmed === true) return this.pending.delete(id);
    }
    return false;
  }

  submit(content: string, turn?: string) {
    const data = readPrompt(content);
    if (!data || typeof data.steerId !== 'string') return false;
    const { steerId } = data;
    if (!validSteerId(steerId)) {
      this.notify(steerId, 'rejected', { reason: 'invalid_steer_id' });
      return false;
    }
    // Replayed UI events must not undo a previous acceptance or enqueue twice.
    if (this.used.has(steerId)) return false;
    this.used.add(steerId);
    const reason = !turn ? 'no_active_turn' : this.capableTurn !== turn
      ? 'unsupported_cli_version' : refusal(data, this.binding);
    if (!turn || reason || !this.reserveAttempt()) {
      this.notify(steerId, 'rejected', { reason: reason ?? 'refused' });
      return false;
    }
    const row = userRow({ text: data.text, attachments: data.attachments });
    Object.assign(row, { steered: true, steerId, steerPending: true });
    Object.assign(row.raw, { steered: true, steerId, steerAttachments: data.attachments });
    const attempt: Attempt = { id: randomUUID(), turn, row };
    this.pending.set(steerId, attempt);
    this.transcript.insert(row);
    const params = { ...claudeTarget(this.binding), steerId, message: data.text, attachments: data.attachments };
    if (!this.write(this.binding, { id: attempt.id, method: 'claude.steer', params })) {
      if (this.pending.has(steerId)) this.settle(steerId, attempt, 'rejected', { reason: 'runtime_closed' });
      return false;
    }
    if (this.pending.has(steerId)) {
      attempt.timer = setTimeout(() => this.unconfirmed(attempt), 60000);
      attempt.timer.unref();
    }
    return true;
  }

  done(packet: DaemonPacket, active?: string) {
    const { result } = packet;
    if (this.probe?.id === packet.id) {
      const supported = packet.success && isRecord(result) && result.steer === true;
      this.capability(supported && this.probe.turn === active ? active : undefined);
      return true;
    }
    if (!isRecord(result) || typeof result.steerId !== 'string') return false;
    const attempt = this.pending.get(result.steerId);
    if (!attempt || attempt.id !== packet.id || attempt.uuid) return false;
    if (result.accepted === false) {
      this.settle(result.steerId, attempt, 'rejected', result);
    } else if (packet.success && result.accepted === true && typeof result.steerUuid === 'string' && result.steerUuid) {
      attempt.uuid = result.steerUuid;
      if (attempt.row.steerPending) this.notify(result.steerId, 'accepted', { steerUuid: attempt.uuid });
    }
    return true;
  }

  receipt(details: Data) {
    const { steerId, steerUuid, status } = details;
    if (typeof steerId !== 'string' || typeof steerUuid !== 'string' || !steerUuid) return;
    const attempt = this.pending.get(steerId);
    if (!attempt || (attempt.uuid && attempt.uuid !== steerUuid)) return;
    if (status !== 'folded' && status !== 'undelivered') return;
    this.settle(steerId, attempt, status, details);
  }

  private settle(steerId: string, attempt: Attempt, status: string, details: Data) {
    clearTimeout(attempt.timer);
    this.pending.delete(steerId);
    const reason = typeof details.reason === 'string' && allowedReasons.has(details.reason) ? details.reason : undefined;
    const rowUuid = typeof details.rowUuid === 'string' ? details.rowUuid : undefined;
    const atResult = details.atResult === true;
    const deferred = status === 'undelivered' && reason === 'deferred_to_next_turn';
    const { row } = attempt;
    if (status === 'folded' || deferred) {
      Object.assign(row, { steered: !deferred, steerPending: false, steerUnconfirmed: false, steerDeferred: deferred });
      Object.assign(row.raw, { steered: !deferred, uuid: rowUuid ?? details.steerUuid });
      if (!deferred && !atResult && this.capableTurn === attempt.turn) {
        row.steerBoundary = this.transcript.boundaryAtCursor();
      }
    } else if (reason === 'cancel_refused_disposed') {
      Object.assign(row, { steerPending: false, steerUnconfirmed: true });
    } else {
      this.transcript.remove(row);
    }
    this.notify(steerId, status, { reason, rowUuid, atResult, steerUuid: attempt.uuid ?? details.steerUuid });
    this.refresh();
  }

  private unconfirmed(attempt: Attempt) {
    clearTimeout(attempt.timer);
    if (!attempt.row.steerPending) return;
    Object.assign(attempt.row, { steerPending: false, steerUnconfirmed: true });
    const id = attempt.row.raw.steerId;
    if (typeof id === 'string') this.notify(id, 'undelivered', { reason: 'cancel_refused_disposed' });
    this.refresh();
  }

  finish() {
    this.capability();
    for (const attempt of this.pending.values()) this.unconfirmed(attempt);
  }

  disconnect() {
    this.finish();
    this.pending.clear();
  }

  dispose() {
    clearTimeout(this.probe?.timer);
    for (const attempt of this.pending.values()) clearTimeout(attempt.timer);
    this.pending.clear();
  }
}
