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
import { callWindowArgs } from '../handlers/helpers';
import {
  dialogs, identifyDialog, parseDialogObject, parseDialogRequest, parseDialogResponse,
  type DialogKind,
} from './dialogProtocol';

interface DialogOwner {
  webview: vscode.Webview;
  bindingId: string;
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

function unanswered(dialog: PendingDialog): boolean {
  return !fs.existsSync(dialog.responsePath) && readRequest(dialog.requestPath) === dialog.snapshot;
}

/** The daemon reads only fully written responses. An existing answer wins even in a race. */
function publishResponse(dialog: PendingDialog, response: object): boolean {
  const temporary = dialog.responsePath + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temporary, JSON.stringify(response), { mode: 0o600, flag: 'wx' });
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
  ) {}

  daemonEnvironment() {
    // Each extension host owns an empty namespace, including after a host restart.
    this.dir ??= fs.mkdtempSync(path.join(tmpdir(), 'ccgui-permission-'));
    return {
      CLAUDE_PERMISSION_DIR: this.dir,
      CLAUDE_SESSION_ID: this.sessionId,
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
    for (const pending of this.pendingShows.values()) {
      if (pending.bridgeRequestId === bridgeRequestId) this.deny(pending);
    }
    this.completed.delete(bridgeRequestId);
  }

  releaseWebview(webview: vscode.Webview): void {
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
    if (typeof requestId !== 'string') return;
    const pending = this.pendingShows.get(kind + ':' + requestId);
    if (!pending || this.currentPage(pending.webview) !== webview
      || pending.dialogToken !== data.dialogToken || !this.live(pending)) return;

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
    for (const pending of this.pendingShows.values()) this.live(pending);
    let names: string[];
    try {
      names = fs.readdirSync(this.dir);
    } catch {
      this.log.appendLine('[BRIDGE] dialog_scan_failed');
      return;
    }
    for (const name of names) this.inspectRequest(this.dir, name);
  }

  private inspectRequest(dir: string, name: string): void {
    const file = identifyDialog(name, this.sessionId);
    if (!file) return;
    const { kind, requestId, response } = file;
    const key = kind + ':' + requestId;
    if (this.pendingShows.has(key)) return;
    const requestPath = path.join(dir, name);
    const responsePath = path.join(dir, response);
    const snapshot = readRequest(requestPath);
    if (!snapshot || fs.existsSync(responsePath)) return;
    const request = parseDialogRequest(snapshot, kind, requestId);
    if (!request || this.completed.get(request.bridgeRequestId)?.keys.has(key)) return;
    const { payload, bridgeRequestId, startedAt } = request;
    const owner = this.ownerFor(bridgeRequestId);
    if (!owner) return;

    const pending: PendingDialog = {
      ...owner, requestId, bridgeRequestId, kind, payload, requestPath, responsePath, snapshot,
      dialogToken: randomUUID(), deadlineMs: startedAt + this.getDialogTimeoutSeconds() * 1000,
    };
    this.pendingShows.set(key, pending);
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
    if (kind === 'askUserQuestion' && this.globalState.get('ccg.ask_user_question_notification_enabled', false)) {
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

  private resolve(pending: PendingDialog, response: object, close = true): boolean {
    const written = publishResponse(pending, response);
    try {
      // With no response, removal still tells the daemon to stop waiting and deny.
      if (readRequest(pending.requestPath) === pending.snapshot) fs.unlinkSync(pending.requestPath);
    } catch {
      this.log.appendLine('[BRIDGE] dialog_request_cleanup_failed');
    }
    if (!written) {
      this.log.appendLine('[BRIDGE] dialog_answer_conflict');
      void vscode.window.showWarningMessage('CCGUI could not deliver this decision. Check the pending task before retrying.');
    }
    this.finish(pending, close);
    return written;
  }

  private finish({ kind, requestId, webview, dialogToken, bridgeRequestId }: PendingDialog, close: boolean): void {
    const key = kind + ':' + requestId;
    this.pendingShows.delete(key);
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
