import { notifyChat } from './ChatNotifications';
import * as fs from 'fs';
import * as path from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import {
  buildRememberedApproval,
  sameRememberedApproval,
  type RememberedApproval,
} from '../../permissionApprovalUtils';
import type { ChatBinding } from './ChatSessions';
import { callWindowArgs } from '../handlers/helpers';
import {
  dialogs, identifyDialog, parseDialogObject, parseDialogRequest, parseDialogResponse,
  type DialogKind,
} from './dialogProtocol';

interface DialogOwner {
  webview: vscode.Webview;
  bindingId: string;
}

interface Execution extends DialogOwner {
  provider: ChatBinding['provider'];
  requestId: string;
  namespace: string;
}

interface CloseSignal {
  kind: DialogKind;
  requestId: string;
  dialogToken: string;
}

interface PendingDialog extends DialogOwner, CloseSignal {
  bridgeRequestId: string;
  deadlineMs: number;
  payload: Record<string, unknown>;
  approval?: RememberedApproval;
  requestPath: string;
  responsePath: string;
  snapshot: string;
}

const MAX_UNDELIVERED_CLOSE_SIGNALS = 64;

function readRequest(file: string): string | undefined {
  try {
    if (fs.lstatSync(file).isFile()) return fs.readFileSync(file, 'utf8');
  } catch {
    // A consumed or inaccessible request is never eligible for approval.
  }
  return undefined;
}

type DialogFile = Pick<PendingDialog, 'kind' | 'requestPath' | 'responsePath' | 'snapshot' | 'deadlineMs'>;

function unanswered(dialog: DialogFile): boolean {
  return !fs.existsSync(dialog.responsePath) && readRequest(dialog.requestPath) === dialog.snapshot;
}

/** The daemon reads only fully written responses. An existing answer wins even in a race. */
function publishResponse(dialog: DialogFile, response: object, scoped: boolean): boolean {
  const temporary = dialog.responsePath + '.' + randomUUID() + '.tmp';
  try {
    // v0.7 canUseTool interprets any non-null answer, including {}, as allow.
    const wire = scoped && response === dialogs.askUserQuestion.deny ? { answers: null } : response;
    fs.writeFileSync(temporary, JSON.stringify(wire), { mode: 0o600, flag: 'wx' });
    if (!unanswered(dialog)) return false;
    if (response !== dialogs[dialog.kind].deny && Date.now() >= dialog.deadlineMs) return false;
    fs.linkSync(temporary, dialog.responsePath);
    return true;
  } catch {
    return false;
  } finally {
    try {
      fs.unlinkSync(temporary);
    } catch {
      // A failed create may not have left a file. The private directory is reclaimed on dispose.
    }
  }
}

export class PermissionIpcService implements vscode.Disposable {
  private watcher?: fs.FSWatcher;
  private scanInterval?: ReturnType<typeof setInterval>;
  private dir?: string;
  private readonly sessionId = randomUUID();
  private readonly namespaces = new Map<ChatBinding, string>();
  private readonly executions = new Map<string, Execution>();
  private readonly pendingShows = new Map<string, PendingDialog>();
  private readonly completed = new Map<string, { webview: vscode.Webview; keys: Set<string> }>();
  private readonly closes = new Map<vscode.Webview, CloseSignal[]>();
  // Old global approvals have no binding identity. Leave them intact but never inherit them.
  private readonly remembered = new Map<vscode.Webview, { bindingId: string; approvals: RememberedApproval[] }>();

  constructor(
    private readonly log: vscode.OutputChannel,
    private readonly ownerFor: (requestId: string) => DialogOwner | undefined,
    private readonly globalState: vscode.Memento,
    private readonly getDialogTimeoutSeconds: () => number,
    private readonly currentPage: (raw: vscode.Webview) => vscode.Webview | undefined = raw => raw,
    private readonly requireScope = false,
  ) {}

  private namespace(binding: ChatBinding) {
    const id = this.namespaces.get(binding) ?? randomUUID();
    this.namespaces.set(binding, id);
    return id;
  }

  /** One namespace per binding and a fresh correlation id per turn. Only
   * the host's live request registry can authorize a dialog or replay. */
  bindExecution(requestId: string, binding: ChatBinding): string {
    const namespace = this.namespace(binding);
    const scope = namespace + '/' + randomUUID();
    this.executions.set(scope, {
      requestId, namespace, provider: binding.provider, bindingId: binding.panelId + '-' + binding.generation, webview: binding.webview,
    });
    return scope;
  }

  daemonEnvironment(binding?: ChatBinding) {
    // Each extension host owns an empty namespace, including after a host restart.
    this.dir ??= fs.mkdtempSync(path.join(tmpdir(), 'ccgui-permission-'));
    return {
      CLAUDE_PERMISSION_DIR: this.dir,
      CLAUDE_SESSION_ID: binding ? this.namespace(binding) : this.sessionId,
      // Keep the daemon safety net beyond even a live change to the maximum UI timeout.
      CLAUDE_PERMISSION_SAFETY_NET_MS: String((3600 + 60) * 1000),
    };
  }

  start(): void {
    if (this.scanInterval) return;
    const dir = this.daemonEnvironment().CLAUDE_PERMISSION_DIR;
    const scan = () => this.scanToolPermissionRequestFiles();
    try {
      this.watcher = fs.watch(dir, scan);
      this.watcher.on('error', () => this.log.appendLine('[BRIDGE] dialog_watch_failed polling'));
    } catch {
      this.log.appendLine('[BRIDGE] dialog_watch_unavailable polling');
    }
    // Also expires background dialogs when webview timers are throttled.
    this.scanInterval = setInterval(scan, 2000);
    scan();
  }

  dispose(): void {
    clearInterval(this.scanInterval);
    this.scanInterval = undefined;
    this.watcher?.close();
    this.watcher = undefined;
    this.namespaces.clear();
    this.executions.clear();
    this.pendingShows.clear();
    this.completed.clear();
    this.closes.clear();
    this.remembered.clear();
    if (this.dir) {
      try {
        fs.rmSync(this.dir, { recursive: true, force: true });
      } catch {
        this.log.appendLine('[BRIDGE] dialog_directory_cleanup_failed');
      }
      this.dir = undefined;
    }
  }

  releaseRequest(bridgeRequestId: string): void {
    for (const [scope, execution] of this.executions) {
      if (execution.requestId === bridgeRequestId) this.executions.delete(scope);
    }
    for (const pending of this.pendingShows.values()) {
      if (pending.bridgeRequestId === bridgeRequestId) this.deny(pending);
    }
    this.completed.delete(bridgeRequestId);
  }

  releaseWebview(webview: vscode.Webview): void {
    for (const binding of this.namespaces.keys()) {
      if (binding.webview === webview) this.namespaces.delete(binding);
    }
    for (const [scope, execution] of this.executions) {
      if (execution.webview === webview) this.executions.delete(scope);
    }
    for (const pending of this.pendingShows.values()) {
      if (pending.webview === webview) this.deny(pending, false);
    }
    for (const [id, entry] of this.completed) {
      if (entry.webview === webview) this.completed.delete(id);
    }
    this.remembered.delete(webview);
    this.closes.delete(webview);
  }

  replayPendingDialogs(webview: vscode.Webview): void {
    this.flushUndeliveredCloseSignals(webview);
    // Map insertion order preserves the daemon's observed dialog order across reloads.
    for (const pending of this.pendingShows.values()) {
      if (pending.webview === webview && this.live(pending)) this.show(pending);
    }
  }

  handleDialogDeliveryAck(webview: vscode.Webview, content: string): void {
    const ack = parseDialogObject(content);
    if (!ack) return;
    const raw = [...this.closes.keys()].find(view => this.currentPage(view) === webview);
    if (!raw) return;
    const signals = this.closes.get(raw);
    if (!signals) return;
    const index = signals.findIndex(signal => dialogs[signal.kind].close === ack.functionName
      && signal.requestId === ack.targetId && signal.dialogToken === ack.dialogToken);
    if (index >= 0) signals.splice(index, 1);
    if (signals.length === 0) this.closes.delete(raw);
  }

  /** Only a committed plan approval can change this binding's permission mode. */
  decide(webview: vscode.Webview, kind: DialogKind, content: string) {
    const data = parseDialogObject(content);
    if (!data) return;
    const requestId = kind === 'permission' ? data.channelId : data.requestId;
    if (typeof requestId !== 'string' || typeof data.dialogToken !== 'string') return;
    const pending = this.pendingShows.get(data.dialogToken);
    if (!pending || pending.kind !== kind || pending.requestId !== requestId
      || this.currentPage(pending.webview) !== webview || !this.live(pending)) return;

    const decision = parseDialogResponse(kind, data, pending.payload);
    if (!decision || !this.resolve(pending, decision.result)) return;
    const { approval } = pending;
    if (decision.remember && approval) {
      const approvals = this.approvals(pending);
      if (!approvals.some(item => sameRememberedApproval(item, approval))) approvals.push(approval);
    }
    return { approvedMode: decision.approvedMode };
  }

  private approvals({ webview, bindingId }: DialogOwner): RememberedApproval[] {
    const previous = this.remembered.get(webview);
    if (previous?.bindingId === bindingId) return previous.approvals;
    const approvals: RememberedApproval[] = [];
    this.remembered.set(webview, { bindingId, approvals });
    return approvals;
  }

  private scanToolPermissionRequestFiles(): void {
    if (!this.dir) return;
    // Different daemon namespaces can use the same channel ID. Only skip
    // files still backing a live dialog in that namespace.
    const shown = new Set<string>();
    for (const pending of this.pendingShows.values()) {
      if (this.live(pending)) shown.add(path.basename(pending.requestPath));
    }
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      this.log.appendLine('[BRIDGE] dialog_scan_failed');
      return;
    }
    for (const name of names) if (!shown.has(name)) this.inspectRequest(this.dir, name);
  }

  private inspectRequest(dir: string, name: string): void {
    const namespace = this.requireScope
      ? [...this.namespaces.values()].find(id => name.includes('-' + id + '-')) : this.sessionId;
    if (!namespace) return;
    const file = identifyDialog(name, namespace);
    if (!file) return;
    const { kind, requestId, response } = file;
    const key = kind + ':' + requestId;
    const requestPath = path.join(dir, name);
    const responsePath = path.join(dir, response);
    const snapshot = readRequest(requestPath);
    if (!snapshot || fs.existsSync(responsePath)) return;
    const request = parseDialogRequest(snapshot, kind, requestId);
    if (!request) return;
    const { payload, executionScope, startedAt } = request;
    const execution = typeof executionScope === 'string' ? this.executions.get(executionScope) : undefined;
    if (this.requireScope && (!execution || execution.namespace !== namespace || request.bridgeRequestId !== undefined)) {
      // In particular, an inter-turn tool with no live scope cannot inherit
      // a neighbouring turn's permissions or block the SDK until its timeout.
      const denied = { kind, requestPath, responsePath, snapshot, deadlineMs: 0 };
      if (publishResponse(denied, dialogs[kind].deny, this.requireScope)) this.removeRequest(denied);
      return;
    }
    const bridgeRequestId = this.requireScope ? execution?.requestId : request.bridgeRequestId;
    if (typeof bridgeRequestId !== 'string' || !bridgeRequestId.trim()
      || this.completed.get(bridgeRequestId)?.keys.has(key)) return;
    const owner = this.ownerFor(bridgeRequestId);
    if (!owner || (execution && (owner.webview !== execution.webview || owner.bindingId !== execution.bindingId))) return;

    const pending: PendingDialog = {
      ...owner, requestId, bridgeRequestId, kind, requestPath, responsePath, snapshot,
      payload: execution && execution.provider !== 'claude' ? { ...payload, provider: execution.provider } : payload,
      dialogToken: randomUUID(), deadlineMs: startedAt + this.getDialogTimeoutSeconds() * 1000,
    };
    this.pendingShows.set(pending.dialogToken, pending);
    if (!this.live(pending)) return;
    if (payload.inputs) {
      const approval = buildRememberedApproval(payload.toolName, payload.inputs, payload.cwd);
      // Opaque requests (including DSH's nested input) identify no concrete
      // target here. Tool name and working directory alone cannot grant access.
      if (approval.command || approval.path) {
        pending.approval = approval;
        if (this.approvals(owner).some(item => sameRememberedApproval(item, approval))) {
          this.resolve(pending, { allow: true }, false);
          return;
        }
      }
    }
    this.flushUndeliveredCloseSignals(owner.webview);
    this.show(pending);
    if (this.requireScope) {
      notifyChat(owner.webview, kind === 'askUserQuestion' ? 'question' : 'approval');
    } else if (kind === 'askUserQuestion' && this.globalState.get('ccg.ask_user_question_notification_enabled', false)) {
      void vscode.window.showInformationMessage('AI is waiting for your answer (AskUserQuestion)');
    }
  }

  private live(pending: PendingDialog): boolean {
    const owner = this.ownerFor(pending.bridgeRequestId);
    if (owner?.webview !== pending.webview || owner.bindingId !== pending.bindingId
      || !unanswered(pending)) {
      this.finish(pending, true);
      return false;
    }
    if (Date.now() >= pending.deadlineMs) {
      this.deny(pending);
      return false;
    }
    return true;
  }

  private deny(pending: PendingDialog, close = true): void {
    // Cancellation may already have withdrawn the file in the daemon.
    if (unanswered(pending)) this.resolve(pending, dialogs[pending.kind].deny, close);
    else this.finish(pending, close);
  }

  private removeRequest(pending: DialogFile): void {
    try {
      if (readRequest(pending.requestPath) === pending.snapshot) fs.unlinkSync(pending.requestPath);
    } catch {
      this.log.appendLine('[BRIDGE] dialog_request_cleanup_failed');
    }
  }

  private resolve(pending: PendingDialog, response: object, close = true): boolean {
    const written = publishResponse(pending, response, this.requireScope);
    this.removeRequest(pending);
    if (!written) {
      this.log.appendLine('[BRIDGE] dialog_answer_conflict');
      void vscode.window.showWarningMessage('CCGUI could not deliver this decision. Check the pending task before retrying.');
    }
    this.finish(pending, close);
    return written;
  }

  private finish({ kind, requestId, webview, dialogToken, bridgeRequestId }: PendingDialog, close: boolean): void {
    const key = kind + ':' + requestId;
    this.pendingShows.delete(dialogToken);
    const done = this.completed.get(bridgeRequestId) ?? { webview, keys: new Set<string>() };
    done.keys.add(key);
    this.completed.set(bridgeRequestId, done);
    if (!close) return;
    const signals = this.closes.get(webview) ?? [];
    if (signals.length >= MAX_UNDELIVERED_CLOSE_SIGNALS) signals.shift();
    signals.push({ kind, requestId, dialogToken });
    this.closes.set(webview, signals);
    const page = this.currentPage(webview);
    if (page) callWindowArgs(page, dialogs[kind].close, [requestId, dialogToken]);
  }

  private show({ kind, webview, payload, dialogToken, deadlineMs }: PendingDialog): void {
    const page = this.currentPage(webview);
    if (page) callWindowArgs(page, dialogs[kind].show, [JSON.stringify({ ...payload, dialogToken, deadlineMs })]);
  }

  private flushUndeliveredCloseSignals(webview: vscode.Webview): void {
    const page = this.currentPage(webview);
    if (!page) return;
    for (const signal of this.closes.get(webview) ?? []) {
      callWindowArgs(page, dialogs[signal.kind].close, [signal.requestId, signal.dialogToken]);
    }
  }
}
