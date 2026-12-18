import { notifyChat } from './ChatNotifications';
import { createHash, randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { callWindowFunction } from '../handlers/helpers';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import { canReviewFileChange } from './CodexEdits';
import type { CodexCall } from './CodexRuntime';
import { requestObject } from './chatRequest';
import { isRecord } from './fileUndoPlan';

type Data = Record<string, unknown>;
interface Entry {
  event: Data;
  method: string;
  params: Data;
  rpcId: string | number;
  interactionKey: string;
  dialogToken: string;
  deliverySequence: number;
  deadlineAt: number;
  commandKey?: string;
  timer?: ReturnType<typeof setTimeout>;
  delivered?: ChatBinding['webview'];
  answering?: boolean;
  closed?: boolean;
  acknowledged?: boolean;
}

const asyncQuestion = 'item/agentMessage/requestUserInput';
const methods = new Set([asyncQuestion, 'item/tool/requestUserInput', 'mcpServer/elicitation/request',
  'item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval']);
const commands = new Set(['codex_interaction_delivery_ack','codex_interaction_response',
  'codex_interaction_error','codex_runtime_frontend_ready']);

// The native service validates each wire format. The host also constrains
// decisions to what this specific question or permission actually offered.
function offered(entry: Entry, result: Data) {
  const { params, method } = entry;
  if (method.endsWith('requestUserInput')) {
    if (!Array.isArray(params.questions) || !isRecord(result.answers)) return false;
    const ids = new Set(params.questions.filter(isRecord).map(q => q.id));
    return Object.keys(result.answers).every(id => ids.has(id));
  }
  if (method === 'item/permissions/requestApproval') {
    return isRecord(result.permissions) && (Object.keys(result.permissions).length === 0 ||
      isDeepStrictEqual(result.permissions, params.permissions));
  }
  if (method === 'mcpServer/elicitation/request') {
    const request = isRecord(params.request) ? params.request : params;
    return result._meta == null || isDeepStrictEqual(result._meta, request._meta);
  }
  const decision = result.decision;
  if (decision === 'cancel' || decision === 'decline') return true;
  if (method === 'item/fileChange/requestApproval' && !canReviewFileChange(params)) return false;
  const advertised = params.availableDecisions ?? params.available_decisions;
  if (Array.isArray(advertised)) return advertised.some(choice => isDeepStrictEqual(choice, decision));
  if (!isRecord(decision)) return decision === 'accept' || decision === 'acceptForSession';
  const amendment = decision.acceptWithExecpolicyAmendment;
  if (isRecord(amendment) && Array.isArray(params.proposedExecpolicyAmendment)) {
    return isDeepStrictEqual(amendment.execpolicy_amendment, params.proposedExecpolicyAmendment);
  }
  const network = decision.applyNetworkPolicyAmendment;
  return isRecord(network) && Array.isArray(params.proposedNetworkPolicyAmendments)
    && params.proposedNetworkPolicyAmendments.some(rule => isDeepStrictEqual(rule, network.network_policy_amendment));
}

export class CodexInteractions {
  private readonly entries = new Map<string, Entry>();
  private readonly resolvedCommands = new Set<string>();
  private sequence = 0;
  private readonly verified = new Set<string>();
  private readonly childTurns = new Map<string, string>();

  constructor(private readonly binding: ChatBinding, private readonly call: CodexCall,
    private readonly timeout: number) {}

  private deliver(entry: Entry) {
    const view = this.binding.page.view;
    if (entry.delivered === view && entry.acknowledged) return;
    entry.delivered = view;
    entry.deliverySequence = ++this.sequence;
    entry.acknowledged = false;
    const { event, method, params, deadlineAt, interactionKey, dialogToken, deliverySequence, closed } = entry;
    callWindowFunction(view, 'onCodexRuntimeEvent', {
      ...event, interactionKey, dialogToken, deliverySequence, resolved: !!closed,
      payload: { method, params: closed ? {} : { ...params, deadlineAt } },
    });
  }

  private close(entry: Entry, confirmed = false) {
    if (entry.closed) return;
    // A local timeout or failed reply must not suppress a native retry.
    if (confirmed && entry.commandKey) this.resolvedCommands.add(entry.commandKey);
    entry.closed = true;
    clearTimeout(entry.timer);
    entry.delivered = undefined;
    this.deliver(entry);
    entry.timer = setTimeout(() => this.entries.delete(entry.interactionKey), 30000);
  }

  private expire(entry: Entry) {
    this.close(entry);
    if (entry.answering) return;
    void this.call(this.binding, 'codex.respondInteractionError', {
      rpcId:entry.rpcId, code:-32001, message:'Interaction expired',
    }).catch(() => this.report(entry, {error:'Codex did not confirm expiry.', retryable:false}));
  }

  private report(entry: Entry, result: Data) {
    callWindowFunction(this.binding.page.view, 'onCodexInteractionResponse',
      { interactionKey:entry.interactionKey, ...result });
  }

  observe(event: Data) {
    if (!isRecord(event.payload)) return;
    const { method, params } = event.payload;
    const rpcId = event.kind === 'interactionResolved' ? event.payload.requestId ?? event.payload.rpcId : event.payload.rpcId;
    if (typeof rpcId !== 'string' && !(typeof rpcId === 'number' && Number.isSafeInteger(rpcId))) return;
    const existing = [...this.entries.values()].find(e => !e.closed && e.rpcId === rpcId);
    if (event.kind === 'interactionResolved') {
      if (existing && existing.event.threadId === event.threadId && (!event.turnId || existing.event.turnId === event.turnId)) {
        this.close(existing, true);
      }
      return;
    }
    if (existing || !isRecord(params) || typeof method !== 'string' || !methods.has(method)
      || params.threadId !== event.threadId || params.turnId !== event.turnId) return;
    // The Webview drops closed dialogs after acknowledging them. Retain only a
    // fingerprint until the turn ends so replay cannot re-open the same prompt.
    const commandKey = method === 'item/commandExecution/requestApproval' && typeof params.itemId === 'string' && params.itemId
      ? createHash('sha256').update(JSON.stringify([rpcId, params])).digest('hex') : undefined;
    if (commandKey && this.resolvedCommands.has(commandKey)) return;
    const deadlineAt = Date.now() + this.timeout;
    const entry: Entry = {event, rpcId, method, params, commandKey, interactionKey:randomUUID(), dialogToken:randomUUID(),
      deliverySequence:0, deadlineAt};
    this.entries.set(entry.interactionKey,entry);
    entry.timer = setTimeout(() => this.expire(entry),this.timeout);
    this.deliver(entry);
    notifyChat(this.binding.webview, method.endsWith('requestApproval') ? 'approval' : 'question');
  }

  // A child turn may be announced before the server has read its ancestry.
  // Only a verified chain terminating at this root can deliver its requests.
  child(event: Data, thread: string) {
    const { kind, turnId, rootThreadId, payload } = event;
    if (!isRecord(payload) || !thread || this.childTurns.size >= 256 && !this.childTurns.has(thread)) return;
    if (kind === 'turnStarted' && typeof turnId === 'string' && turnId) {
      this.childTurns.set(thread, turnId);
      return;
    }
    if (rootThreadId !== this.binding.sessionId) return;
    if (kind === 'threadRelationVerified') {
      const parent = payload.parentThreadId;
      if (this.verified.size < 256 && typeof parent === 'string'
        && (parent === rootThreadId || this.verified.has(parent))) this.verified.add(thread);
      return;
    }
    if (!this.verified.has(thread)) return;
    if (kind === 'interactionResolved') return this.observe(event);
    if (!turnId || turnId !== this.childTurns.get(thread)) return;
    if (kind === 'interactionRequested') this.observe(event);
    else if (kind === 'orphanTurnTerminal') {
      this.childTurns.delete(thread);
      for (const entry of this.entries.values()) {
        if (entry.event.threadId === thread && entry.event.turnId === turnId) this.close(entry);
      }
    } else this.invalidatePreview(event);
  }

  supports(event: string) { return commands.has(event); }

  invalidatePreview(event: Data) {
    if (!isRecord(event.payload)) return;
    const { kind, threadId, turnId, payload } = event;
    if (kind !== 'item/fileChange/patchUpdated' && kind !== 'fileChangeUpdated') return;
    const itemId = kind === 'fileChangeUpdated' ? event.itemId : payload.itemId;
    const current = kind === 'fileChangeUpdated' ? payload.item : payload;
    for (const entry of this.entries.values()) {
      if (entry.closed || entry.answering || entry.method !== 'item/fileChange/requestApproval'
        || entry.event.threadId !== threadId || entry.event.turnId !== turnId || entry.event.itemId !== itemId
        || canReviewFileChange(entry.params, current)) continue;
      // Withdraw ownership synchronously. A queued click, including one from
      // the realm before a reload, cannot approve the replacement patch.
      this.close(entry);
      this.report(entry, { requestType: 'codex_preview_changed' });
      void this.answer(entry, false, { decision: 'decline' });
    }
  }

  async handle({event, content, webview}: BridgeMessage) {
    const data = requestObject(content);
    if (!data || webview !== this.binding.page.view) return false;
    if (event === 'codex_runtime_frontend_ready') {
      if (!Number.isSafeInteger(data.pageGeneration)) return false;
      for (const entry of this.entries.values()) if (!entry.answering || entry.closed) this.deliver(entry);
      return true;
    }
    const entry = typeof data.interactionKey === 'string' && this.entries.get(data.interactionKey);
    if (!entry || data.dialogToken !== entry.dialogToken || entry.deliverySequence !== data.deliverySequence
      || entry.delivered !== webview) return false;
    if (event === 'codex_interaction_delivery_ack') {
      if (data.phase !== (entry.closed ? 'close' : 'show')) return false;
      entry.acknowledged = true;
      if (entry.closed) {
        clearTimeout(entry.timer);
        this.entries.delete(entry.interactionKey);
      }
      return true;
    }
    if (entry.closed || entry.answering || Date.now() >= entry.deadlineAt) return false;
    const error = event === 'codex_interaction_error';
    if (!error && (!isRecord(data.result) || !offered(entry, data.result))) {
      this.report(entry,{error:'Answer does not match this request.',retryable:true});
      return false;
    }
    return this.answer(entry, error, data.result);
  }

  private async answer(entry: Entry, error: boolean, result: unknown) {
    entry.answering = true;
    const rpcId = entry.rpcId;
    try {
      const response = await (error
        ? this.call(this.binding,'codex.respondInteractionError',{rpcId,code:-32001,message:'Unable to display interaction'})
        : this.call(this.binding,'codex.respondInteraction',{rpcId,result}));
      if (!isRecord(response) || response.replied !== true) throw new Error('delivery_unconfirmed');
      const followUp = response.followUp;
      this.report(entry,{replied:true, followUp: isRecord(followUp) && followUp.threadId === this.binding.sessionId
        && typeof followUp.text === 'string' ? followUp : undefined});
      this.close(entry, true);
      return true;
    } catch (cause) {
      entry.answering = false;
      const retryable = !entry.closed && cause instanceof Error && cause.message === 'INVALID_INTERACTION_RESULT';
      this.report(entry,{error:'Check the current Codex request.',retryable,deliveryUnconfirmed:!retryable});
      if (!retryable) this.close(entry);
      else this.deliver(entry);
      return false;
    }
  }

  finish(completed: boolean) {
    this.resolvedCommands.clear();
    this.verified.clear();
    this.childTurns.clear();
    for (const entry of this.entries.values()) {
      if (entry.method !== asyncQuestion || !completed) this.close(entry);
    }
  }

  dispose() {
    this.finish(false);
    for (const entry of this.entries.values()) clearTimeout(entry.timer);
    this.entries.clear();
  }
}
