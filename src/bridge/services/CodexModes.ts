import * as vscode from 'vscode';
import { defaultCodexAccess } from '../codexAccess';
import { callWindowFunction } from '../handlers/helpers';
import type { BridgeMessage } from '../types';
import type { ChatBinding } from './ChatSessions';
import { trustedClaudeDirectory } from './ClaudeRuntime';
import { requestObject } from './chatRequest';
import { CodexEdits } from './CodexEdits';
import { CodexPreferences } from './CodexPreferences';
import { workspaceDiff } from './CodexWorkspaceDiff';
import type { DiffService } from './DiffService';
import type { FileUndoService } from './FileUndoService';
import { isRecord } from './fileUndoPlan';
import { evidenceOwner } from './PageChannel';

type NativeCall<T> = (binding: ChatBinding, method: string, params: Record<string, unknown>) => Promise<T>;
type Settings = Record<keyof typeof defaultCodexAccess, string>;

const settingEvents = new Set([
  'codex_update_settings', 'set_codex_collaboration_mode', 'set_codex_approval_preset', 'set_codex_sandbox_selection',
]);
const editEvents = new Set(['show_editable_diff', 'undo_file_changes', 'undo_all_file_changes']);
const operations = new Map([
  ['codex_compact', 'codex.compact'], ['codex_review', 'codex.review'], ['execute_codex_plan', 'codex.executePlan'],
]);
const sandboxes = new Map([
  ['readOnly', 'read-only'], ['workspaceWrite', 'workspace-write'], ['dangerFullAccess', 'danger-full-access'],
]);
const choices: Record<string, Set<string>> = {
  approvalPreset: new Set(['request', 'auto', 'sandboxed-auto', 'full-access']),
  collaborationMode: new Set(['default', 'plan']),
  sandboxSelection: new Set(sandboxes.values()),
  sandboxSource: new Set(['user', 'default', 'migrated', 'native']),
  permissionMode: new Set(['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions']),
};

function readSettings(event: string, content: string, data: Record<string, unknown>, prior: Settings) {
  let patch: unknown = data.settings;
  if (event === 'set_codex_collaboration_mode') patch = { collaborationMode: content };
  if (event === 'set_codex_approval_preset') patch = { approvalPreset: content };
  if (event === 'set_codex_sandbox_selection') patch = { sandboxSelection: data.selection, sandboxSource: 'user' };
  return mergeSettings(prior, patch);
}

function mergeSettings(prior: Settings, patch: unknown) {
  if (!isRecord(patch) || !Object.keys(patch).length || Object.entries(patch).some(([key, value]) =>
    !Object.prototype.hasOwnProperty.call(choices, key) || typeof value !== 'string' || !choices[key].has(value))) return;
  const next = { ...prior, ...patch };
  if (next.sandboxSelection === 'danger-full-access') {
    if (next.approvalPreset === 'auto') return;
    if (next.approvalPreset === 'sandboxed-auto') {
      // A preset-only change can tighten inherited access. Never accept an
      // explicit conflicting sandbox, including in a saved workspace snapshot.
      if ('sandboxSelection' in patch) return;
      next.sandboxSelection = 'workspace-write';
      next.sandboxSource = 'user';
    }
  }
  return next;
}

function initialSettings(workspace: { access: unknown } | undefined): Settings {
  if (workspace && workspace.access === undefined) return { ...defaultCodexAccess };
  const saved = workspace?.access;
  if (isRecord(saved) && Object.keys(saved).length === Object.keys(defaultCodexAccess).length) {
    const selection = mergeSettings(defaultCodexAccess, saved);
    if (selection) return selection;
  }
  // An untrusted root or damaged preference must never grant full access.
  return { ...defaultCodexAccess, permissionMode: 'default', sandboxSelection: 'workspace-write' };
}

// Native settings can contain instructions and private paths. Keep the compact controls only.
export function effectiveSettings(raw: Record<string, unknown>) {
  const mode = isRecord(raw.collaborationMode) ? raw.collaborationMode.mode : raw.collaborationMode;
  const sandbox = isRecord(raw.sandboxPolicy) ? raw.sandboxPolicy.type : raw.sandboxPolicy;
  const { approvalsReviewer, approvalPolicy } = raw;
  return {
    collaborationMode: typeof mode === 'string' && choices.collaborationMode.has(mode) ? mode : undefined,
    sandbox: typeof sandbox === 'string' ? sandboxes.get(sandbox) ?? (choices.sandboxSelection.has(sandbox) ? sandbox : undefined) : undefined,
    approvalPolicy: typeof approvalPolicy === 'string' && ['never', 'on-request', 'on-failure', 'untrusted'].includes(approvalPolicy)
      ? approvalPolicy : undefined,
    approvalsReviewer: approvalsReviewer === 'user' || approvalsReviewer === 'auto_review' ? approvalsReviewer : undefined,
  };
}

interface State {
  selection: Settings;
  effective?: ReturnType<typeof effectiveSettings>;
  blocked?: boolean;
  pending?: Promise<boolean>;
  plan?: { id: string; text: string; turnId: string };
  diff?: object;
}

/** The app-server receives a full settings snapshot on each turn. updateSettings
 * only queues a revision. It never proves the CLI has applied the selection. */
export class CodexModes {
  private readonly states = new WeakMap<ChatBinding, State>();
  private readonly edits: CodexEdits;

  constructor(private readonly call: NativeCall<unknown>, private readonly run: NativeCall<boolean | 'cancelled'>,
    undo: FileUndoService, diff: DiffService, private readonly preferences = new CodexPreferences()) {
    this.edits = new CodexEdits(undo, diff);
  }

  private get(binding: ChatBinding) {
    let state = this.states.get(binding);
    if (!state) {
      state = { selection: initialSettings(this.preferences.restore(binding)) };
      binding.mode = state.selection.permissionMode;
      this.states.set(binding, state);
    }
    return state;
  }

  supports(event: string) {
    return settingEvents.has(event) || operations.has(event) || editEvents.has(event) || event === 'codex_read_workspace_diff'
      || event === 'set_model' || event === 'set_reasoning_effort';
  }

  async ready(binding: ChatBinding) {
    // The /plan command can submit its prompt in the very same DOM task.
    await this.get(binding).pending;
  }

  params(binding: ChatBinding): Record<string, unknown> | undefined {
    const { blocked, pending, selection } = this.get(binding);
    if (blocked || pending) return;
    return { ...selection };
  }

  restore(binding: ChatBinding) {
    if (binding.provider !== 'codex') return;
    this.report(binding);
    const plan = this.get(binding).plan;
    if (plan) callWindowFunction(binding.page.view, 'onCodexRuntimeEvent', {
      kind: 'planUpdated', threadId: binding.sessionId, turnId: plan.turnId, payload: { item: plan, authoritative: true },
    });
  }

  private report(binding: ChatBinding, extra?: Record<string, unknown>) {
    const { selection, effective, blocked } = this.get(binding);
    callWindowFunction(binding.page.view, 'onCodexInteractionResponse', {
      requestType: 'codex_mode_snapshot', selection, effective, blocked: !!blocked, ...extra,
    });
  }

  observe(binding: ChatBinding, event: Record<string, unknown>) {
    if (binding.provider !== 'codex') return;
    const { kind, payload, threadId, turnId } = event;
    const state = this.get(binding);
    if (kind === 'runtimeReset' || (kind === 'runtimeStateChanged' && isRecord(payload) && payload.state === 'failed')) {
      state.plan = state.effective = undefined;
      this.edits.clear(binding);
      this.report(binding);
      return;
    }
    if (!isRecord(payload) || (threadId && threadId !== binding.sessionId)) return;
    if (kind === 'thread/settings/updated') {
      state.effective = effectiveSettings(payload);
      this.report(binding);
    }
    if (kind === 'turnStarted' && turnId !== state.plan?.turnId) state.plan = undefined;
    if (kind === 'operationDone') {
      if (payload.outcome !== 'completed' && turnId === state.plan?.turnId) state.plan = undefined;
      if (payload.outcome === 'failed' && typeof payload.error === 'string'
        && /sandbox|approval|permission|settings/i.test(payload.error)) {
        state.blocked = true;
        this.report(binding);
      }
      this.edits.clear(binding);
    }
    const item = payload.item;
    if (kind === 'planUpdated' && isRecord(item) && typeof turnId === 'string' && threadId === binding.sessionId) {
      state.plan = payload.authoritative === true && typeof item.id === 'string' && item.id === event.itemId
        && typeof item.text === 'string' && item.text.trim() ? { id: item.id, text: item.text.trim(), turnId } : undefined;
    }
    this.edits.observe(binding, event);
  }

  async handle(message: BridgeMessage, binding: ChatBinding): Promise<boolean> {
    const { event, content, webview } = message;
    if (binding.provider !== 'codex' || binding.page.view !== webview || !this.supports(event)) return false;
    const trusted = trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
    if (event === 'set_model' || event === 'set_reasoning_effort') {
      return !!trusted && this.preferences.select(binding, message, event === 'set_model' ? 'model' : 'effort');
    }
    const data = requestObject(content) ?? {};
    if (editEvents.has(event)) return !!trusted && this.edits.handle(message, binding, data);
    const state = this.get(binding);
    if (event === 'codex_read_workspace_diff') {
      const sessionId = binding.sessionId;
      const marker = state.diff = {};
      const result = trusted ? await workspaceDiff(binding.workspace, binding.cwd)
        : { repository: false, error: 'Open a trusted Git workspace first.' };
      if (state.diff !== marker || sessionId !== binding.sessionId) return false;
      state.diff = undefined;
      callWindowFunction(webview, 'onCodexWorkspaceDiff', { ...result, sessionId });
      return result.repository;
    }
    const requestId = typeof data.requestId === 'string' && data.requestId.trim() && data.requestId.length <= 200
      ? data.requestId : undefined;
    const method = operations.get(event);
    const allowed = !!trusted && !binding.codexArchived && !binding.cancelTransition;
    if (method) return this.execute(message, binding, method, data, allowed, requestId);
    const settings = readSettings(event, content, data, state.selection);
    if (state.pending || !settings || !allowed) {
      if (!state.pending) state.blocked = true;
      this.report(binding, { requestType: 'codex_update_settings', requestId, error: 'Codex settings update failed' });
      return false;
    }
    state.pending = this.update(binding, state, settings, requestId, message.confirmed);
    try { return await state.pending; }
    finally { state.pending = undefined; }
  }

  private async update(binding: ChatBinding, state: State, settings: Settings, requestId?: string, confirmed?: boolean) {
    const response = { requestType: 'codex_update_settings', requestedSettings: settings, requestId };
    const owner = evidenceOwner(binding.page.view);
    const remember = confirmed ? this.preferences.beginAccess(binding) : undefined;
    let result: unknown;
    try {
      result = await this.call(binding, 'codex.updateSettings', {
        settings, model: binding.model, reasoningEffort: binding.effort,
      });
    } catch {
      // A disconnect and a missing acknowledgement both leave access uncertain.
    }
    state.blocked = true;
    if (!owner || owner !== evidenceOwner(binding.page.view)) return false;
    const revision = isRecord(result) && result.applied === false && typeof result.revision === 'number'
      && Number.isSafeInteger(result.revision) && result.revision > 0 ? result.revision : undefined;
    const accepted = revision && (!remember || await remember(settings));
    if (owner !== evidenceOwner(binding.page.view)) return false;
    if (accepted) {
      state.selection = settings;
      state.blocked = false;
      binding.mode = settings.permissionMode;
      this.report(binding, { ...response, revision, applied: false });
      return true;
    }
    this.report(binding, { ...response, error: 'Codex settings update failed' });
    return false;
  }

  private async execute(message: BridgeMessage, binding: ChatBinding, method: string,
    data: Record<string, unknown>, allowed: boolean, requestId?: string) {
    const { event: requestType, webview } = message;
    const threadId = binding.sessionId;
    const { plan } = this.get(binding);
    const params = this.params(binding);
    const current = allowed && requestId && !!threadId && data.threadId === threadId;
    const executePlan = method === 'codex.executePlan';
    let result: boolean | 'cancelled' = false;
    if (current && params && (!executePlan || (plan && plan.id === data.planItemId && plan.text === data.planText))) {
      if (executePlan) Object.assign(params, { planItemId: plan?.id, planText: plan?.text });
      try { result = await this.run(binding, method, params); }
      catch { result = false; }
    }
    const error = result === false
      ? 'Codex operation failed. Check the active thread and access settings before retrying.' : undefined;
    callWindowFunction(webview, 'onCodexInteractionResponse', {
      requestType, requestId, threadId: typeof data.threadId === 'string' ? data.threadId : null, success: result === true, error,
      outcome: result === 'cancelled' ? result : result ? 'completed' : 'failed',
    });
    return result === true;
  }
}
