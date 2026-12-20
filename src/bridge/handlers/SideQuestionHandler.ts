import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import type { BridgeMessage } from '../types';
import type { ChatBinding, ChatSessions } from '../services/ChatSessions';
import type { DaemonPacket, DaemonPool } from '../services/DaemonPool';
import { bindClaudeConfig } from '../services/claudeConfigDirectory';
import { prepareClaudeRuntime } from '../services/ClaudeRuntime';
import { claudeTarget, validSteerId } from '../services/ClaudeSteer';
import { requestObject } from '../services/chatRequest';
import { supplierForTurn } from '../services/SessionSuppliers';
import { isRecord } from '../services/fileUndoPlan';
import { callWindowFunction } from './helpers';

interface Pending {
  id: string;
  requestId: string;
  view: vscode.Webview;
  sessionId: string;
  supplierId?: string;
  timer: NodeJS.Timeout;
}

const errors = new Set(['side_question_unsupported', 'side_question_stale', 'side_question_runtime_busy',
  'side_question_timeout', 'side_question_model_failed', 'daemon_unavailable']);

function answer(packet: DaemonPacket) {
  const value = packet.result;
  if (packet.success && isRecord(value)) {
    const response = value.response || (isRecord(value.refusalFallback) && value.refusalFallback.content);
    return typeof response === 'string' && response ? { success:true, response }
      : { success:false, code:'side_question_no_answer' };
  }
  return { success:false, code:packet.code && errors.has(packet.code) ? packet.code : 'side_question_failed' };
}

function parameters(binding: ChatBinding, data: Record<string, unknown>, cli: string, streaming: boolean, busy: boolean) {
  const { question, history, model, reasoningEffort } = data;
  if (binding.provider !== 'claude' || binding.cancelTransition || binding.resumeId
    || data.sessionId !== (binding.sessionId || null)
    || data.runtimeSessionEpoch !== claudeTarget(binding).runtimeSessionEpoch
    || typeof question !== 'string' || !question.trim() || question.length > 200000
    || (model !== undefined && (typeof model !== 'string' || !/^[^\s\x00-\x1F]{1,256}$/.test(model)))
    || (reasoningEffort !== undefined && typeof reasoningEffort !== 'string')
    || !Array.isArray(history) || history.length > 50
    || !history.every((pair: unknown) => isRecord(pair) && typeof pair.question === 'string' && typeof pair.response === 'string')) return;
  if (data.supplierId !== ((busy ? binding.activeSupplier?.supplierId : binding.supplierId) || null)
    || !vscode.workspace.isTrusted) return;
  const route = busy ? binding.activeSupplier : supplierForTurn(binding);
  if (!route || (route.supplierId || null) !== data.supplierId) return;
  const params = { ...claudeTarget(binding), ...route, model, reasoningEffort, question:question.trim(),
    history:history.map(({ question, response }) => ({ question, response })) };
  if (prepareClaudeRuntime(binding, params, vscode.workspace.isTrusted, streaming, cli) && bindClaudeConfig(binding, cli)) return params;
}

// The daemon multiplexes /btw separately from turns. Never acquire a chat writer,
// create a user row, or interrupt a foreground request on cancellation.
export class SideQuestionHandler {
  private readonly pending = new Map<ChatBinding, Map<string, Pending>>();
  constructor(private readonly pool: DaemonPool, private readonly sessions: ChatSessions) {}

  private busy(binding: ChatBinding) {
    return !!binding.followUpId || this.sessions.ids(binding, true).length > 0;
  }

  handle(message: BridgeMessage, binding: ChatBinding, cli: string, streaming: boolean) {
    const { webview:view, event } = message;
    const data = requestObject(message.content);
    if (!data || !validSteerId(data.requestId) || view !== binding.page.view) return false;
    const { requestId } = data;
    const requests = this.pending.get(binding) ?? new Map<string, Pending>();
    const existing = requests.get(requestId);
    if (event === 'cancel_side_question') {
      if (!existing || existing.view !== view) return false;
      this.cancel(binding, existing);
      return true;
    }
    if (existing) return false;
    let params;
    try { params = parameters(binding, data, cli, streaming, this.busy(binding)); }
    catch { /* The catalog or native configuration changed. Refresh the binding before retrying. */ }
    if (!params || requests.size >= 8) {
      callWindowFunction(view, 'onSideQuestionResult', { requestId, success:false,
        code: params ? 'side_question_runtime_busy' : 'side_question_stale' });
      return false;
    }
    const id = randomUUID();
    const timer = setTimeout(() => {
      const item = requests.get(requestId);
      if (item?.id !== id) return;
      this.cancel(binding, item);
      callWindowFunction(view, 'onSideQuestionResult', { requestId, success:false, code:'side_question_timeout' });
    }, 120000);
    timer.unref();
    requests.set(requestId, { id, requestId, view, timer, supplierId:params.supplierId, sessionId:binding.sessionId });
    this.pending.set(binding, requests);
    if (this.pool.write(binding, { id, method:'claude.askSideQuestion', params:{ ...params, sideQuestionId:id } })) return true;
    this.packet(binding, { id, done:true, success:false, code:'daemon_unavailable' });
    return false;
  }

  packet(binding: ChatBinding, packet: DaemonPacket) {
    const requests = this.pending.get(binding);
    if (!requests || !packet.done) return false;
    const item = [...requests.values()].find(row => row.id === packet.id);
    if (!item) return false;
    this.remove(binding, item);
    const supplierId = this.busy(binding) ? binding.activeSupplier?.supplierId : binding.supplierId;
    const current = item.view === binding.page.view && (!item.sessionId || item.sessionId === binding.sessionId)
      && (supplierId || undefined) === item.supplierId;
    callWindowFunction(item.view, 'onSideQuestionResult', { requestId:item.requestId,
      ...(current ? answer(packet) : { success:false, code:'side_question_stale' }) });
    this.pool.idle(binding);
    return true;
  }

  private remove(binding: ChatBinding, item: Pending) {
    clearTimeout(item.timer);
    const requests = this.pending.get(binding);
    requests?.delete(item.requestId);
    if (!requests?.size) this.pending.delete(binding);
  }

  private cancel(binding: ChatBinding, item: Pending) {
    this.remove(binding, item);
    this.pool.expireRead(binding, item.id);
    this.pool.write(binding, { id:randomUUID(), method:'claude.cancelSideQuestion', params:{ sideQuestionId:item.id } }, false);
    this.pool.idle(binding);
  }

  release(binding: ChatBinding, disconnected = false) {
    for (const item of this.pending.get(binding)?.values() ?? []) {
      if (disconnected) this.packet(binding, { id:item.id, done:true, success:false, code:'daemon_unavailable' });
      else this.cancel(binding, item);
    }
  }
}
