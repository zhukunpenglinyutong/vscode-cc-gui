import { supplierForTurn } from './SessionSuppliers';
import { codexUpgradeRunning } from './CodexHomebrew';
import { notifyChat } from './ChatNotifications';
import { randomUUID } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import * as vscode from 'vscode';
import { probeCodex, codexCliMessage, type CodexProbe } from '../../codexCliIntegrity';
import { callWindowArgs, callWindowFunction } from '../handlers/helpers';
import type { BridgeMessage } from '../types';
import { isSend, type ChatBinding, type ChatSessions } from './ChatSessions';
import { chatRequest, requestObject } from './chatRequest';
import { claudeAttachments, trustedClaudeDirectory } from './ClaudeRuntime';
import { CodexInteractions } from './CodexInteractions';
import { CodexSteer } from './CodexSteer';
import { CodexTranscript } from './CodexTranscript';
import { CodexModes, effectiveSettings } from './CodexModes';
import { CodexPreferences, validCodexEffort } from './CodexPreferences';
import type { FileUndoService } from './FileUndoService';
import type { DiffService } from './DiffService';
import { CodexCatalog } from './CodexCatalog';
import type { DaemonPacket, DaemonPool } from './DaemonPool';
import { isRecord } from './fileUndoPlan';
import { isValidSessionId } from './historyEntrypoint';

type Data = Record<string, unknown>;
export type CodexCall = (binding: ChatBinding, method: string, params?: Data) => Promise<unknown>;
type Outcome = boolean | 'cancelled';
type SendDecision = boolean | 'codex_archived' | 'codex_busy' | 'codex_other_writer'
  | 'codex_cli_unavailable' | 'codex_unconfirmed' | 'send_cancelled';

interface Operation {
  id: string;
  method: string;
  prompt?: Data;
  operationId?: string;
  turnId?: string;
  temporary?: string;
  preflight?: { reservation?: string };
  accepted?: (result: SendDecision) => void;
  complete: (result: Outcome) => void;
  timeout?: ReturnType<typeof setTimeout>;
}

interface Runtime {
  dialogs: CodexInteractions;
  steer: CodexSteer;
  epoch: string;
  generation: number;
  probe?: Promise<CodexProbe>;
  pending: Map<string, (packet?: DaemonPacket) => void>;
  active?: Operation;
  releasing?: boolean;
  connecting?: boolean;
}

function warn(binding: ChatBinding, message: string) {
  callWindowArgs(binding.page.view, 'addToast', [message, 'error']);
  return false;
}

// The UI already receives item snapshots from the transcript. Forward only
// fields consumed by native controls, never settings bodies or CLI diagnostics.
function controlPayload(kind: string, payload: Data) {
  switch (kind) {
    case 'operationQueued':
    case 'runtimeReset':
    case 'turnStarted':
      return {};
    case 'operationDone':
      return { outcome: ['completed', 'cancelled', 'interrupted'].find(v => v === payload.outcome) ?? 'failed' };
    case 'runtimeStateChanged':
      return { state: ['starting', 'initializing', 'ready', 'draining', 'stopped', 'failed'].find(v => v === payload.state) };
    case 'thread/settings/updated': {
      const { collaborationMode, sandbox, approvalPolicy, approvalsReviewer } = effectiveSettings(payload);
      return { collaborationMode: { mode: collaborationMode }, sandboxPolicy: sandbox, approvalPolicy, approvalsReviewer };
    }
    case 'planUpdated': {
      const { item, authoritative } = payload;
      if (!isRecord(item) || typeof item.text !== 'string' || typeof item.id !== 'string') return;
      return { item: { id: item.id, text: item.text }, authoritative: authoritative === true };
    }
    case 'threadNameUpdated':
      if (typeof payload.threadName === 'string') return { threadName: payload.threadName };
      return;
    case 'nativeNotification':
      if (payload.method === 'account/updated' || payload.method === 'skills/changed') return { method: payload.method };
  }
}

/** One daemon per binding. The process fence lives in DaemonPool. A fresh
 * session epoch also fences delayed events from a retired native service. */
export class CodexRuntime {
  private readonly runtimes = new Map<ChatBinding, Runtime>();
  private readonly transcripts = new WeakMap<ChatBinding, CodexTranscript>();
  private readonly disconnected = new WeakSet<ChatBinding>();
  private readonly writers = new Map<string, ChatBinding>();
  private readonly modes: CodexModes;
  private readonly catalog: CodexCatalog;

  constructor(private readonly sessions: ChatSessions, private readonly pool: DaemonPool,
    private readonly extension: string, private readonly node: () => string | undefined,
    private readonly sequence: () => number, private readonly enrich: (data: Data, referencesOnly?: boolean) => void,
    private readonly dialogTimeout: () => number, undo: FileUndoService, diff: DiffService, authorized: () => boolean,
    preferences: CodexPreferences) {
    this.modes = new CodexModes(this.call, this.run.bind(this), undo, diff, preferences);
    this.catalog = new CodexCatalog(this.call, authorized);
  }

  supplierChanged(binding: ChatBinding) {
    this.catalog.invalidate(binding);
  }

  transcript(binding: ChatBinding) {
    let transcript = this.transcripts.get(binding);
    if (!transcript) {
      transcript = new CodexTranscript(binding, this.sequence);
      this.transcripts.set(binding, transcript);
    }
    return transcript;
  }

  private state(binding: ChatBinding) {
    let state = this.runtimes.get(binding);
    if (!state) {
      const epoch = randomUUID();
      state = { steer: new CodexSteer(binding, this.call, epoch), dialogs: new CodexInteractions(binding, this.call, this.dialogTimeout()), epoch, generation: 0, pending: new Map() };
      this.runtimes.set(binding, state);
    }
    return state;
  }

  private async launch(binding: ChatBinding, state: Runtime, operation?: Operation) {
    const probe = state.probe ??= probeCodex(this.extension, this.node());
    const cli = await probe;
    if (operation && state.active !== operation) return;
    if (this.sessions.get(binding.webview) !== binding || this.runtimes.get(binding) !== state) return;
    if (cli.status !== 'ready') {
      // A catalog read and a send can share one probe. Report it only once.
      if (state.probe === probe) {
        state.probe = undefined;
        warn(binding, codexCliMessage(cli, vscode.env.language));
      }
      return 'codex_cli_unavailable';
    }
    const cwd = trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
    if (!cwd) return;
    return { channelId: binding.panelId, sessionEpoch: state.epoch, cwd, codexCommandPrefix: cli.command };
  }

  readonly call: CodexCall = async (binding, method, params = {}) => {
    if (codexUpgradeRunning()) throw new Error('runtime_unavailable');
    if (binding.provider !== 'codex' || this.sessions.get(binding.webview) !== binding) throw new Error('stale_binding');
    const state = this.state(binding);
    // Controls must still reach a running child after its supplier is deleted.
    const steer = method === 'codex.steer' || method === 'codex.getCapabilities';
    const active = state.active;
    const control = steer || ['codex.releaseThread','codex.abortTurn','codex.respondInteraction','codex.respondInteractionError'].includes(method);
    const route = control ? {} : state.active ? binding.activeSupplier : supplierForTurn(binding);
    const launch = await this.launch(binding, state);
    // Native Stop addresses the current operation. A probe may outlive its owner.
    if (method === 'codex.abortTurn' && (!active || state.active !== active
        || this.sessions.request(active.id)?.phase !== 'stopping')) throw new Error('stale_turn');
    if (steer && (!active || state.active !== active || active.turnId !== params.turnId
        || this.sessions.request(active.id)?.phase !== 'running')) throw new Error('stale_turn');
    if (route && !control && route.supplierId !== (state.active ? binding.activeSupplier?.supplierId : binding.supplierId || undefined)) {
      throw new Error('supplier_changed');
    }
    if (codexUpgradeRunning() || !launch || launch === 'codex_cli_unavailable'
      || (state.releasing && method !== 'codex.releaseThread')) throw new Error('runtime_unavailable');
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const complete = (packet?: DaemonPacket) => {
        if (!state.pending.delete(id)) return;
        clearTimeout(timer);
        this.pool.expireRead(binding, id);
        // The daemon sends an explicit steer refusal in the failure envelope.
        // CodexSteer validates the attempt and reason before reporting it.
        if (packet?.success || (method === 'codex.steer' && packet?.success === false
          && isRecord(packet.result) && packet.result.accepted === false)) resolve(packet.result);
        else reject(new Error(packet?.code ?? (packet ? 'native_failure' : 'delivery_unconfirmed')));
      };
      const timer = setTimeout(complete, method === 'codex.abortTurn' ? 10000 : 20000);
      state.pending.set(id, complete);
      const payload = { threadId: binding.sessionId || undefined, ...params, ...launch, ...route };
      if (!this.pool.write(binding, {id, method, params: payload}, !steer)) complete();
    });
  };

  ownedElsewhere(binding: ChatBinding, thread: string) {
    const owner = this.writers.get(thread);
    return !!owner && owner !== binding;
  }

  private reserve(binding: ChatBinding) {
    const thread = binding.sessionId;
    if (!thread) return true;
    if (this.ownedElsewhere(binding, thread)) return false;
    this.writers.set(thread, binding);
    return true;
  }

  busy(binding: ChatBinding) {
    const state = this.runtimes.get(binding);
    return !!(state?.active || state?.connecting || state?.releasing);
  }

  async preconnect(binding: ChatBinding) {
    if (codexUpgradeRunning() || this.busy(binding) || binding.codexArchived || !this.reserve(binding)) return false;
    const state = this.state(binding);
    state.connecting = true;
    try {
      await this.call(binding, 'codex.preconnect');
      this.connected(binding);
      return true;
    } catch {
      if (this.runtimes.get(binding) === state) this.dispose(binding);
      return false;
    } finally {
      state.connecting = false;
    }
  }

  async release(binding: ChatBinding) {
    const state = this.runtimes.get(binding);
    if (!state) return true;
    if (this.busy(binding)) return warn(binding, 'Stop the Codex turn before releasing its thread.');
    state.releasing = true;
    try {
      if (this.pool.pid(binding)) {
        const result = await this.call(binding, 'codex.releaseThread', { onlyIfIdle: true });
        if (!isRecord(result) || (result.released !== null && result.released !== binding.sessionId)) return false;
      }
      if (this.runtimes.get(binding) !== state) return false;
      this.dispose(binding);
      return true;
    } catch {
      return warn(binding, 'Codex thread could not be released. Check pending approvals and retry.');
    } finally {
      state.releasing = false;
    }
  }

  async abort(binding: ChatBinding, target?: string) {
    const state = this.runtimes.get(binding);
    const op = state?.active;
    const request = op && this.sessions.request(op.id);
    if (!state || !op || op.id !== target || !request || request.phase === 'stopping') return false;
    request.phase = 'stopping';
    if (op.preflight) {
      // Nothing reached the daemon. Retire the ticket before its probe can resume.
      this.finish(binding, state, 'cancelled');
      return true;
    }
    clearTimeout(op.timeout);
    op.timeout = setTimeout(() => {
      if (state.active === op) this.dispose(binding);
    }, 11000);
    try {
      const result = await this.call(binding, 'codex.abortTurn');
      if (isRecord(result) && result.stopped === true) return true;
    } catch { /* A missing stop acknowledgement requires retiring this child. */ }
    if (state.active === op) this.dispose(binding);
    return false;
  }

  options(binding: ChatBinding) {
    this.modes.restore(binding);
    callWindowFunction(binding.page.view, 'applyBackendTabState', {
      provider: binding.provider, model: binding.model, permissionMode: binding.mode,
      reasoningEffort: binding.effort, codexFastMode: binding.codexFastMode ?? 'normal',
    });
  }

  restore(binding: ChatBinding) {
    this.options(binding);
    this.transcript(binding).restore();
    this.runtimes.get(binding)?.steer.restore();
  }

  handle(message: BridgeMessage, binding: ChatBinding) {
    const { event, content, turnId } = message;
    if (this.modes.supports(event)) return this.modes.handle(message, binding);
    const cwd = trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
    if (!cwd) return;
    if (event === 'steerCapabilitiesRequest' || event === 'steer_message') {
      const state = this.runtimes.get(binding);
      const op = state?.active;
      if (!state || !op?.prompt || op.id !== turnId || this.sessions.request(op.id)?.phase !== 'running') return false;
      if (event === 'steerCapabilitiesRequest') return state.steer.query(content, op.turnId);
      if (!op.operationId) return false;
      return state.steer.submit(content, op.operationId, op.turnId, data => {
        const context: Data = { text: data.text, fileTags: data.fileTags };
        // This operation has no separate selection block. Resolve every
        // explicit tag, independent of the active editor and its selection.
        if (Array.isArray(data.fileTags) && data.fileTags.length) this.enrich(context, true);
        const files = isRecord(context.openedFiles) ? context.openedFiles.vscodeContext : undefined;
        const input = { files, attachments: data.attachments };
        this.prepareImages(input, op);
        return input;
      });
    }
    if (this.catalog.supports(event)) return this.catalog.handle(message, binding, cwd);
    const dialogs = this.state(binding).dialogs;
    if (dialogs.supports(event)) return dialogs.handle(message);
    if (isSend(event)) return this.send(binding, message, cwd);
    const data = requestObject(content);
    if (event === 'abort' || event === 'interrupt_session' || event === 'codex_abort_turn') {
      return this.abort(binding, turnId);
    }
    if (event !== 'codex_preconnect' && event !== 'codex_release_thread') return;
    if (!data || (data.threadId && data.threadId !== binding.sessionId)) return false;
    return event === 'codex_preconnect' ? this.preconnect(binding) : this.release(binding);
  }

  private checkedSkills(binding: ChatBinding, value: unknown, cwd: string) {
    const skills = this.catalog.skills(binding, value, cwd);
    if (!skills) warn(binding, vscode.env.language.startsWith('zh')
      ? '无法核实选中的 Codex 技能。请在设置中刷新 Skills，重新选择后重试。'
      : 'The selected Codex skill is unverified. Refresh Settings → Skills, select it again and retry.');
    return skills;
  }

  async send(binding: ChatBinding, message: BridgeMessage, cwd: string) {
    const command = chatRequest(message.event, message.content, binding);
    if (!message.confirmed || command?.provider !== 'codex') return false;
    const { params } = command;
    if (this.transcript(binding).has(params.clientMessageId)) return false;
    const model = params.model || binding.model;
    if (typeof model !== 'string' || /[\s\x00-\x1F]/.test(model)) return false;
    const effort = params.reasoningEffort ?? binding.effort;
    if (effort !== '' && !validCodexEffort(effort)) return false;
    const selected = binding.supplierId;
    await this.modes.ready(binding);
    if (selected !== binding.supplierId) return warn(binding, 'Supplier changed. Verify the selection and retry.');
    const options = this.modes.params(binding);
    if (this.sessions.get(message.webview) !== binding) return false;
    // Settings can refresh the catalog while we wait for mode changes. A retained
    // display row does not authorize an unverified path on a new or failed read.
    const skills = this.checkedSkills(binding, params.skills, cwd);
    if (!skills) return false;
    if (!this.catalog.allowsEffort(binding, model, effort)) {
      return warn(binding, 'Refresh the Codex catalog and check the selected model and skills.');
    }
    if (!options || (params.permissionMode && params.permissionMode !== options.permissionMode)) {
      return warn(binding, 'Check the Codex access settings before sending.');
    }
    const input = { text:params.text, message:params.text, attachments:params.attachments, model,
      agent: params.agent, streaming: params.streaming,
      fileTags: params.fileTags, contextBarFile: params.contextBarFile,
      clientMessageId: params.clientMessageId, reasoningEffort: effort || undefined, skills,
      serviceTier: params.codexFastMode === 'fast' ? 'fast' : '', ...options };
    return new Promise<SendDecision>(resolve => {
      void this.run(binding, 'codex.send', input, resolve).then(() => resolve(false));
    });
  }

  async run(binding: ChatBinding, method: string, params: Data, accepted?: (result: SendDecision) => void): Promise<Outcome> {
    if (codexUpgradeRunning()) return warn(binding, 'Codex is updating. Retry after installation finishes.');
    if (binding.provider !== 'codex' || this.sessions.get(binding.webview) !== binding) return false;
    if (binding.codexArchived || binding.cancelTransition || this.busy(binding)) {
      accepted?.(binding.codexArchived ? 'codex_archived' : 'codex_busy');
      return false;
    }
    // Reject before supplierForTurn records a selection on the inspecting tab.
    if (this.sessions.hasWriter(binding) || this.ownedElsewhere(binding, binding.sessionId)) {
      accepted?.('codex_other_writer');
      return false;
    }
    try { Object.assign(params,supplierForTurn(binding)); }
    catch { return warn(binding, 'Supplier unavailable. Select a configured supplier and retry.'); }
    const heldWriter = this.writers.get(binding.sessionId) === binding;
    if (!this.reserve(binding)) return false;
    const state = this.state(binding);
    const id = randomUUID();
    this.sessions.track(id, 'send_message', binding, params, true);
    binding.status = 'Running';
    return new Promise<Outcome>(complete => {
      const op: Operation = {
        id, method, accepted, complete, prompt: method === 'codex.send' ? { ...params } : undefined,
        preflight: { reservation: heldWriter ? undefined : binding.sessionId },
      };
      state.active = op;
      op.timeout = setTimeout(() => {
        if (state.active === op) this.dispose(binding);
      }, 25000);
      // Stop or disposal can settle the operation while the shared CLI probe is pending.
      void this.startOperation(binding, state, op, params);
    });
  }

  private async startOperation(binding: ChatBinding, state: Runtime, op: Operation, params: Data) {
    try {
      const launch = await this.launch(binding, state, op);
      if (state.active !== op) return;
      const request = this.sessions.request(op.id);
      // The probe may outlive a catalog refresh or a change to the physical cwd.
      if (!launch || launch === 'codex_cli_unavailable' || !request || request.phase === 'stopping'
          || (op.prompt && !this.checkedSkills(binding, params.skills, launch.cwd))) {
        if (!launch && request && request.phase !== 'stopping' && this.sessions.get(binding.webview) === binding
            && this.runtimes.get(binding) === state) {
          warn(binding, vscode.env.language.startsWith('zh')
            ? 'Codex 工作目录不可用。请检查目录和工作区信任状态后重试。'
            : 'Codex working directory unavailable. Check the directory and workspace trust, then retry.');
        }
        this.finish(binding, state, launch === 'codex_cli_unavailable' ? launch : 'cancelled');
      } else {
        if (op.prompt) this.prepare(params, op);
        const payload = { ...params, ...launch, threadId: binding.sessionId || undefined };
        // Keep this attempt's reservation refundable until a child takes the write.
        if (this.pool.write(binding, { id: op.id, method: op.method, params: payload })) op.preflight = undefined;
        else if (state.active === op) this.finish(binding, state, false);
      }
    } catch {
      if (state.active === op) this.finish(binding, state, false);
    }
  }

  private prepare(params: Data, op: Operation) {
    // The native API takes a single IDE block. Keep private selection text
    // out of transcript rows and never forward unverified page-supplied paths.
    const context: Data = { fileTags: params.fileTags, contextBarFile: params.contextBarFile, text: params.text };
    const prompt = isRecord(params.agent) ? params.agent.prompt : undefined;
    delete params.agent;
    delete params.streaming;
    delete params.fileTags;
    delete params.contextBarFile;
    this.enrich(context);
    if (isRecord(context.openedFiles)) {
      const { active, selection, vscodeContext } = context.openedFiles;
      const value = [
        typeof active === 'string' && 'Active file: ' + active,
        isRecord(selection) && typeof selection.selectedText === 'string' && selection.selectedText,
        typeof vscodeContext === 'string' && vscodeContext,
      ].filter(Boolean).join('\n\n');
      if (value) params.additionalContext = { ide_context: { kind: 'application', value } };
    }
    if (typeof prompt === 'string' && prompt.trim()) {
      params.additionalContext = {
        ...(isRecord(params.additionalContext) ? params.additionalContext : {}),
        agent_prompt: { kind: 'application', value: prompt },
      };
    }
    this.prepareImages(params, op);
  }

  private prepareImages(params: Data, op: Operation) {
    if (params.attachments === undefined) return;
    const files = claudeAttachments(params.attachments);
    if (!files || files.some(item => item.vscodeContent)) throw new Error('unsupported_attachment');
    const root = op.temporary ?? mkdtempSync(join(tmpdir(), 'ccgui-input-'));
    op.temporary = root;
    params.attachments = files.map(file => {
      const path = join(root, randomUUID() + '.' + file.mediaType.slice(6));
      writeFileSync(path, Buffer.from(file.data, 'base64'), { mode: 0o600, flag: 'wx' });
      return { path };
    });
  }

  private finish(binding: ChatBinding, state: Runtime, result: Outcome | 'codex_cli_unavailable') {
    const op = state.active;
    if (!op) return;
    if (binding.activeSupplier?.supplierId !== binding.supplierId) this.catalog.invalidate(binding);
    state.steer.finish();
    state.active = undefined;
    // A pre-existing connection still owns its thread after a local refusal.
    const reserved = op.preflight?.reservation;
    if (reserved && this.writers.get(reserved) === binding) this.writers.delete(reserved);
    state.dialogs.finish(result === true);
    clearTimeout(op.timeout);
    if (op.temporary) {
      try { rmSync(op.temporary, { recursive:true, force:true }); }
      catch { warn(binding, 'Could not remove temporary Codex attachments.'); }
    }
    const failure = result === false ? (vscode.env.language.startsWith('zh')
      ? 'Codex 未确认本次请求是否完成。请先检查会话记录，避免重复发送。'
      : 'Codex did not confirm completion. Check the thread before sending again.') : undefined;
    if (failure) warn(binding, failure);
    const streamId = this.transcript(binding).finish(failure);
    binding.status = 'Idle';
    binding.page.endTurn();
    binding.page.view.postMessage({type:'turn_changed', turnId:undefined});
    callWindowArgs(binding.page.view, 'showLoading', [false, streamId ?? '0']);
    const phase = this.sessions.request(op.id)?.phase;
    if (result === true && phase === 'running') {
      notifyChat(binding.webview, 'complete');
    }
    this.sessions.finish(op.id);
    if (result === 'codex_cli_unavailable') {
      op.accepted?.(result);
      op.complete(false);
    } else {
      const cancelled = result === 'cancelled' && phase === 'stopping';
      op.accepted?.(result === false ? 'codex_unconfirmed' : cancelled ? 'send_cancelled' : false);
      op.complete(result);
    }
    this.pool.idle(binding);
  }

  private connected(binding: ChatBinding) {
    if (this.disconnected.delete(binding)) {
      callWindowFunction(binding.page.view, 'onCodexRuntimeEvent', { kind: 'runtimeReconnected', payload: {} });
    }
  }

  private accept(binding: ChatBinding, op: Operation) {
    const request = this.sessions.request(op.id);
    if (request?.phase !== 'pending') return;
    clearTimeout(op.timeout);
    request.phase = 'running';
    this.connected(binding);
    this.transcript(binding).start(op.id, op.prompt);
    op.accepted?.(true);
    op.accepted = undefined;
  }

  packet(binding: ChatBinding, packet: DaemonPacket) {
    const state = this.runtimes.get(binding);
    if (!state || this.sessions.get(binding.webview) !== binding) return;
    if (packet.event === 'codex_event' && packet.details) return this.event(binding, state, packet.details);
    if (packet.done && state.pending.has(packet.id)) return state.pending.get(packet.id)?.(packet);
    const op = state.active;
    if (!op || packet.id !== op.id) return;
    if (packet.done) this.finish(binding, state, packet.cancelled ? 'cancelled' : !!packet.success);
    else if (packet.line) this.transcript(binding).line(packet.line, binding.sessionId, op.turnId, op.id, state.steer);
  }

  private event(binding: ChatBinding, state: Runtime, event: Data) {
    const { channelId, sessionEpoch, kind, payload, threadId, rootThreadId, turnId, clientOperationId } = event;
    if (channelId !== binding.panelId || sessionEpoch !== state.epoch || event.provider !== 'codex'
      || !isRecord(payload) || typeof kind !== 'string') return;
    const generation = kind === 'runtimeStateChanged' ? payload.runtimeGeneration : event.runtimeGeneration;
    if (typeof generation !== 'number' || !Number.isSafeInteger(generation) || generation < state.generation) return;
    if (generation > state.generation) {
      if (kind !== 'runtimeStateChanged') return;
      state.dialogs.finish(false);
      state.generation = generation;
    }
    const op = state.active;
    if (kind === 'operationQueued') {
      if (!op || op.operationId || typeof clientOperationId !== 'string') return;
      op.operationId = clientOperationId;
    }
    if (kind === 'steerResult') return state.steer.receive(event, payload);
    if (clientOperationId && clientOperationId !== op?.operationId) return;
    if (threadId && typeof threadId !== 'string') return;
    if (kind === 'threadStarted' && op && typeof threadId === 'string') {
      const request = this.sessions.request(op.id);
      if (!request || !isValidSessionId(threadId) || (rootThreadId && rootThreadId !== threadId)
        || !this.sessions.claim(request, threadId) || !this.reserve(binding)) return this.dispose(binding);
      callWindowArgs(binding.page.view, 'setSessionId', [threadId]);
    }
    if (typeof threadId === 'string' && threadId && threadId !== binding.sessionId) {
      if (op && binding.sessionId && this.sessions.request(op.id)?.phase === 'running') state.dialogs.child(event, threadId);
      return;
    }
    if (rootThreadId && rootThreadId !== binding.sessionId) return;
    if (kind === 'turnStarted' && op && clientOperationId && typeof turnId === 'string' && !op.turnId) {
      op.turnId = turnId;
      void state.steer.start(turnId);
    }
    if (kind === 'interactionResolved') return state.dialogs.observe(event);
    if (turnId && turnId !== op?.turnId) return;
    this.modes.observe(binding, event);
    state.dialogs.invalidatePreview(event);
    if (kind === 'runtimeReset') state.dialogs.finish(false);
    if (kind === 'interactionRequested') {
      if (op && turnId && threadId && this.sessions.request(op.id)?.phase === 'running') state.dialogs.observe(event);
      return;
    }
    if ((kind === 'turnStarted' || kind === 'operationAcked') && op && clientOperationId && threadId) this.accept(binding, op);
    if (kind === 'operationDone' && !op) return;
    if (kind === 'nativeNotification' && payload.method === 'account/updated') this.catalog.invalidate(binding);
    const projection = controlPayload(kind, payload);
    if (projection) callWindowFunction(binding.page.view, 'onCodexRuntimeEvent', {
      kind, provider: 'codex', channelId, sessionEpoch, threadId, rootThreadId, clientOperationId,
      turnId, itemId: event.itemId, runtimeGeneration: generation, payload: projection,
    });
  }

  dispose(binding: ChatBinding) {
    const state = this.runtimes.get(binding);
    if (!state) return;
    this.catalog.invalidate(binding);
    this.runtimes.delete(binding);
    for (const complete of state.pending.values()) complete();
    this.finish(binding, state, false);
    state.dialogs.dispose();
    if (this.sessions.get(binding.webview) === binding) {
      this.disconnected.add(binding);
      // A lost daemon cannot send operationDone to clear the page's FIFO.
      const reset = { kind: 'runtimeReset', provider: 'codex', threadId: binding.sessionId, payload: {} };
      this.modes.observe(binding, reset);
      callWindowFunction(binding.page.view, 'onCodexRuntimeEvent', reset);
    }
    this.transcripts.get(binding)?.dispose();
    if (this.writers.get(binding.sessionId) === binding) this.writers.delete(binding.sessionId);
    this.pool.release(binding);
  }
}
