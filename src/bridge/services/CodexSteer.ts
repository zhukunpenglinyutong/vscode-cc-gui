import { callWindowFunction } from '../handlers/helpers';
import type { ChatBinding } from './ChatSessions';
import type { CodexCall } from './CodexRuntime';
import { validSteerId } from './ClaudeSteer';
import { userContentBlocks } from './ClaudeStreamTranscript';
import { codexSteerText } from './codexHistoryUserText';
import { requestObject, validSend } from './chatRequest';
import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;
type Target = { sessionId: string; threadId: string; turnId: string; runtimeSessionEpoch: string };
type Attempt = { target: Target; operation: string; receipt?: Data; blocks?: Data[] };
type Prepared = { files: unknown; attachments: unknown };

const refusals = new Set(['no_active_turn', 'runtime_closed', 'skill_requires_turn', 'attachment_failed']);

export class CodexSteer {
  private attempts = new Map<string, Attempt>();
  private probe?: string;
  private enabled?: Target;

  constructor(private binding: ChatBinding, private call: CodexCall, private epoch: string) {}

  query(id: string, turn?: string) {
    if (!validSteerId(id)) return false;
    this.enabled = undefined;
    this.probe = id;
    // An operation can be acknowledged before the native turn starts.
    return turn ? this.start(turn) : true;
  }

  async start(turn: string) {
    const requestId = this.probe;
    if (!requestId) return false;
    const sessionId = this.binding.sessionId;
    const target = { sessionId, threadId: sessionId, turnId: turn, runtimeSessionEpoch: this.epoch };
    const reply = await this.call(this.binding, 'codex.getCapabilities', { sessionId, turnId: turn }).catch(() => null);
    if (requestId !== this.probe || sessionId !== this.binding.sessionId) return false;
    this.probe = undefined;
    const steer = isRecord(reply) && reply.steer === true && reply.threadId === sessionId && reply.turnId === turn;
    if (steer) this.enabled = target;
    callWindowFunction(this.binding.page.view, 'onSteerCapabilities', { ...target, requestId, provider: 'codex', steer });
    return true;
  }

  submit(content: string, operation: string, turn: string | undefined, prepare: (data: Data) => Prepared) {
    const data = requestObject(content);
    if (!data || !validSteerId(data.steerId) || this.attempts.has(data.steerId)) return false;
    const { steerId } = data;
    const target = this.enabled;
    const reject = (reason: string) => {
      callWindowFunction(this.binding.page.view, 'onSteerReceipt', { steerId, status: 'rejected', reason,
        sessionId: this.binding.sessionId, threadId: this.binding.sessionId,
        turnId: validSteerId(data.turnId) ? data.turnId : '', runtimeSessionEpoch: this.epoch });
      return false;
    };
    if (!target || target.turnId !== turn || data.provider !== 'codex' || data.sessionId !== this.binding.sessionId
        || Object.entries(target).some(([key, value]) => data[key] !== value)) return reject('no_active_turn');
    if (data.skills !== undefined) return reject('skill_requires_turn');
    if (!validSend(data, data.attachments !== undefined) || typeof data.text !== 'string'
        || data.text.length > 200000 || (Array.isArray(data.attachments) && data.attachments.length > 10)) {
      return reject('attachment_failed');
    }
    if (this.attempts.size >= 64) {
      const settled = [...this.attempts].find(([, entry]) => entry.receipt);
      if (!settled) return reject('refused');
      this.attempts.delete(settled[0]);
    }
    let input: Prepared;
    try { input = prepare(data); } catch { return reject('attachment_failed'); }
    const attempt: Attempt = { target, operation, blocks: userContentBlocks(data.text, data.attachments) };
    this.attempts.set(steerId, attempt);
    const message = codexSteerText(data.text, steerId, input.files);
    void this.call(this.binding, 'codex.steer', { message, attachments:input.attachments, ...target, steerId })
      .catch(() => undefined).then(result => this.acknowledge(steerId, attempt, result));
    return true;
  }

  private acknowledge(id: string, attempt: Attempt, result: unknown) {
    if (this.attempts.get(id) !== attempt) return;
    if (isRecord(result) && result.steerId === id
        && (result.deliveryUnconfirmed === undefined || result.deliveryUnconfirmed === false)) {
      if (result.accepted === true) return; // Only the native item confirms delivery.
      if (result.accepted === false && typeof result.reason === 'string' && refusals.has(result.reason)) {
        return this.settle(id, 'rejected', result.reason);
      }
    }
    this.settle(id, 'undelivered', 'delivery_unknown');
  }

  displayBlocks(id: unknown, thread: string, turn?: string) {
    const item = validSteerId(id) ? this.attempts.get(id) : undefined;
    if (item && item.target.threadId === thread && item.target.turnId === turn) return item.blocks;
  }

  receive(event: Data, payload: Data) {
    const { steerId, status } = payload;
    if (!validSteerId(steerId) || (status !== 'folded' && status !== 'undelivered')) return;
    const item = this.attempts.get(steerId);
    if (!item || item.operation !== event.clientOperationId || event.threadId !== item.target.threadId
        || event.turnId !== item.target.turnId || this.binding.sessionId !== item.target.sessionId) return;
    this.settle(steerId, status, status === 'folded' ? undefined : 'delivery_unknown');
  }

  private settle(steerId: string, status: string, reason?: string) {
    const item = this.attempts.get(steerId);
    if (!item || (item.receipt && (item.receipt.reason !== 'delivery_unknown' || status === 'undelivered'))) return;
    item.receipt = { ...item.target, steerId, status, reason, atResult: false };
    if (status === 'rejected') delete item.blocks;
    callWindowFunction(this.binding.page.view, 'onSteerReceipt', item.receipt);
  }

  restore() {
    for (const { receipt } of this.attempts.values()) {
      if (receipt) callWindowFunction(this.binding.page.view, 'onSteerReceipt', receipt);
    }
  }

  finish() {
    this.enabled = undefined;
    this.probe = undefined;
    for (const [id, item] of this.attempts) {
      delete item.blocks;
      if (!item.receipt) this.settle(id, 'undelivered', 'delivery_unknown');
    }
  }
}
