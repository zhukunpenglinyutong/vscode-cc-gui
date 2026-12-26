import { callWindowFunction } from '../handlers/helpers';
import type { ChatBinding } from './ChatSessions';
import type { CodexCall } from './CodexRuntime';
import { validSteerId } from './ClaudeSteer';
import { requestObject, validSend } from './chatRequest';
import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;
type Target = { sessionId: string; threadId: string; turnId: string; runtimeSessionEpoch: string };
type Attempt = { target: Target; operation: string; receipt?: Data };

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

  submit(content: string, operation: string, turn: string | undefined, prepare: (data: Data) => Data) {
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
    let input: Data;
    try { input = prepare(data); } catch { return reject('attachment_failed'); }
    const attempt = { target, operation };
    this.attempts.set(steerId, attempt);
    void this.call(this.binding, 'codex.steer', { ...input, ...target, steerId }).then(result => {
      if (isRecord(result) && result.steerId === steerId && result.accepted === false) {
        this.settle(steerId, 'rejected', 'no_active_turn');
      } else if (!isRecord(result) || result.steerId !== steerId || !result.accepted || result.deliveryUnconfirmed) {
        this.settle(steerId, 'undelivered', 'delivery_unknown');
      }
    }, () => this.settle(steerId, 'undelivered', 'delivery_unknown'));
    return true;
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
      if (!item.receipt) this.settle(id, 'undelivered', 'delivery_unknown');
    }
  }
}
