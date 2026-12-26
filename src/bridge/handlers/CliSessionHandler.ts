import { createHash } from 'crypto';
import { isKnownDshPresetId } from '../../../ai-bridge/services/dsh/preset-overlay.js';
import { dshEndpoint } from '../services/DshSettingsStore';
import * as vscode from 'vscode';
import { cliEnabled, getCliToolDefinition, validCliModel, type CliToolId } from '../../cli/cliTools';
import { cliEnvironment, probeCli } from '../../cli/cliProbe';
import { NodeDetector } from '../../nodeDetector';
import type { ChatBinding, ChatSessions } from '../services/ChatSessions';
import { isSend } from '../services/ChatSessions';
import { claudeAttachments, trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { requestObject } from '../services/chatRequest';
import type { CliRuntime } from '../services/CliRuntime';
import type { BridgeMessage } from '../types';
import { callWindowArgs, callWindowFunction } from './helpers';

const idleKey = 'geminiIdleReapMinutes';

function validMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 1440;
}

const quotaEvents = new Map([
  ['get_grok_plan_usage', 'updateGrokPlanUsage'],
  ['get_omp_plan_usage', 'updateOmpPlanUsage'],
  ['retry_gemini_plan_usage', 'updateGeminiPlanUsage'],
  ['get_gemini_plan_usage', 'updateGeminiPlanUsage'],
]);

function trusted(binding: ChatBinding) {
  return trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
}

function presetKey(binding: ChatBinding) {
  const identity = [binding.workspace, binding.cwd, binding.dshEndpoint, binding.sessionId];
  return 'dsh.preset.' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function validPreset(value: unknown): value is string {
  return value === '' || (typeof value === 'string' && isKnownDshPresetId(value));
}

export class CliSessionHandler {
  private changingIdle = false;
  private readonly loginRequired = new WeakSet<ChatBinding>();
  private readonly quotaJobs = new WeakMap<vscode.Webview, Set<string>>();
  private readonly paths = new WeakMap<ChatBinding, string>();
  constructor(private readonly context: vscode.ExtensionContext, private readonly sessions: ChatSessions,
    private readonly runtime: CliRuntime, private readonly release: (binding: ChatBinding) => void) {}

  async verify(binding: ChatBinding, id: CliToolId) {
    if (!cliEnabled(id) || !trusted(binding)) return;
    const view = binding.page.view;
    const status = await probeCli(id, NodeDetector.find(this.context) ?? '', this.context.extensionPath);
    if (this.sessions.get(view) !== binding || !trusted(binding)) return;
    const current = this.paths.get(binding);
    if (status.path && (!current || binding.provider !== id || current === status.path)) return status.path;
    const reason = status.error ?? 'path_changed';
    const next = reason === 'unsupported_version' ? 'Update agy to 1.1.15 or later.'
      : reason === 'lookalike' ? 'Select the Antigravity agy executable.'
      : 'Check the CLI path, version and execute permission, then open a new chat.';
    callWindowArgs(view, 'addToast', [status.name + ' (' + reason + '). ' + next, 'error']);
  }

  bind(binding: ChatBinding, path: string) {
    this.paths.set(binding, path);
    if (binding.provider === 'dsh') binding.dshEndpoint ??= dshEndpoint();
  }

  environment(binding: ChatBinding) {
    const path = this.paths.get(binding);
    if (!path || !cliEnabled(binding.provider) || getCliToolDefinition(binding.provider)?.runtime !== 'daemon') return;
    const env = cliEnvironment(binding.provider, path);
    if (binding.provider === 'gemini') env.GEMINI_IDLE_REAP_MINUTES = String(this.idleMinutes());
    return env;
  }

  private idleMinutes() {
    const value = this.context.globalState.get<unknown>(idleKey);
    return validMinutes(value) ? value : 30;
  }

  private async changeIdle(message: BridgeMessage) {
    const { content, webview, confirmed } = message;
    const data = requestObject(content);
    if (!confirmed || this.changingIdle || !data || Object.keys(data).length !== 1 || !validMinutes(data[idleKey])) return false;
    for (const page of this.sessions.pages) {
      if (page.provider === 'gemini' && this.sessions.hasWriter(page)) return false;
    }
    this.changingIdle = true;
    try {
      await this.context.globalState.update(idleKey, data[idleKey]);
      // The watchdog reads its environment at startup. Only idle agy
      // processes need replacing. Other channels keep their connections.
      for (const page of this.sessions.pages) {
        if (page.provider !== 'gemini') continue;
        if (!this.sessions.hasWriter(page)) this.release(page);
        callWindowFunction(page.page.view, 'updateGeminiIdleReapMinutes', { [idleKey]: this.idleMinutes() });
      }
      return !!this.sessions.get(webview);
    } catch {
      return false;
    } finally {
      this.changingIdle = false;
    }
  }

  async savePreset(binding: ChatBinding, value: string) {
    if (binding.provider !== 'dsh' || !validPreset(value) || binding.cliOptionPending) return false;
    binding.cliOptionPending = true;
    try {
      if (binding.sessionId) await this.context.globalState.update(presetKey(binding), value || undefined);
      binding.dshPreset = value;
      return true;
    } catch {
      callWindowArgs(binding.page.view, 'addToast', ['DSH preset save failed. Select the preset again.', 'error']);
      return false;
    } finally {
      binding.cliOptionPending = false;
    }
  }

  restore(binding: ChatBinding) {
    if (binding.provider === 'dsh' && binding.dshPreset === undefined) {
      binding.dshEndpoint ??= dshEndpoint();
      const saved = binding.sessionId ? this.context.globalState.get<unknown>(presetKey(binding), '') : '';
      binding.dshPreset = validPreset(saved) ? saved : '';
    }
    if (binding.provider === 'omp') {
      callWindowArgs(binding.page.view, 'onOmpApprovalModeReceived', [binding.ompApprovalMode ?? 'default']);
    }
    callWindowFunction(binding.page.view, 'applyBackendTabState', {
      provider: binding.provider, model: binding.model, permissionMode: binding.mode,
      dshPreset: binding.dshPreset, geminiSandbox: binding.geminiSandbox === true,
    });
  }

  private async quota(binding: ChatBinding, message: BridgeMessage, callback: string) {
    const { provider, model } = binding;
    const { content, webview } = message;
    const retry = provider === 'gemini' && message.event === 'retry_gemini_plan_usage';
    if (!cliEnabled(provider) || !getCliToolDefinition(provider)?.quota
      || (!retry && message.event !== 'get_' + provider + '_plan_usage')) return false;
    if (provider === 'gemini' && !/^\d{1,16}$/.test(content)) return false;
    if (provider === 'omp' && content !== model) return false;
    // The Antigravity menu and context bar have independent request IDs.
    // A bar refresh during login retry must share its result, even while paused.
    const pending = this.quotaJobs.get(webview);
    if (provider === 'gemini' && pending) {
      pending.add(content);
      return true;
    }
    if (provider === 'gemini' && !retry && this.loginRequired.has(binding)) {
      callWindowArgs(webview, callback, [content, JSON.stringify({ status:'unavailable', reasonCode:'auth_required' })]);
      return true;
    }
    const requests = new Set([content]);
    this.quotaJobs.set(webview, requests);
    const current = () => this.sessions.get(webview) === binding && this.quotaJobs.get(webview) === requests
      && (provider !== 'omp' || binding.model === model);
    try {
      const path = this.paths.get(binding) ?? await this.verify(binding, provider);
      if (!current()) return false;
      if (path) this.bind(binding, path);
      const result = await this.runtime.quota(binding, path ?? '');
      if (!current()) return false;
      if (provider === 'gemini') {
        if (result.reasonCode === 'auth_required') this.loginRequired.add(binding);
        else if (result.status === 'ok') this.loginRequired.delete(binding);
        const snapshot = JSON.stringify(result);
        for (const id of requests) callWindowArgs(webview, callback, [id, snapshot]);
      } else callWindowFunction(webview, callback, result);
      return true;
    } finally {
      if (this.quotaJobs.get(webview) === requests) this.quotaJobs.delete(webview);
    }
  }

  handle(message: BridgeMessage, binding: ChatBinding) {
    const { provider } = binding;
    const { event, content, confirmed } = message;
    if (!cliEnabled(provider) || !trusted(binding)) return;
    if (provider === 'dsh' && binding.dshEndpoint && binding.dshEndpoint !== dshEndpoint()
      && (isSend(event) || ['set_dsh_preset', 'load_history_data', 'deep_search_history', 'load_session'].includes(event))) {
      callWindowArgs(message.webview, 'addToast', ['DSH host changed. Open a new DSH chat before continuing.', 'error']);
      return false;
    }
    const quota = quotaEvents.get(event);
    if (quota) return this.quota(binding, message, quota);
    if (event === 'set_provider') return content === provider;
    if (event === 'set_model') {
      if (!validCliModel(content)) return false;
      binding.model = content;
      return true;
    }
    if (provider === 'gemini' && event === 'get_gemini_idle_reap_minutes') {
      callWindowFunction(message.webview, 'updateGeminiIdleReapMinutes', { [idleKey]: this.idleMinutes() });
      return true;
    }
    if (provider === 'gemini' && event === 'set_gemini_idle_reap_minutes') return this.changeIdle(message);
    if (provider === 'gemini' && event === 'set_gemini_sandbox') {
      binding.sandboxRejected = true;
      if (!confirmed || this.sessions.hasWriter(binding) || !['true', 'false'].includes(content)) return false;
      binding.geminiSandbox = content === 'true';
      binding.sandboxRejected = false;
      return true;
    }
    if (event === 'set_dsh_preset') {
      return confirmed && !this.sessions.hasWriter(binding) && this.savePreset(binding, content);
    }
    if (event === 'set_omp_approval_mode') {
      if (!confirmed || provider !== 'omp' || this.sessions.hasWriter(binding)
        || !['default', 'always-ask', 'write', 'yolo'].includes(content)) return false;
      binding.ompApprovalMode = content;
      return true;
    }
    if (event === 'set_mode') {
      if (!confirmed || this.sessions.hasWriter(binding) || !getCliToolDefinition(provider)?.modes.includes(content)) return false;
      binding.mode = content;
      return true;
    }
    if (isSend(event)) return this.checkSend(binding, message);
  }

  private async checkSend(binding: ChatBinding, message: BridgeMessage) {
    const { provider } = binding;
    if (!message.confirmed || !cliEnabled(provider) || this.sessions.hasWriter(binding)) return false;
    const path = await this.verify(binding, provider);
    if (!path || this.sessions.get(message.webview) !== binding || this.sessions.hasWriter(binding)) return false;
    this.bind(binding, path);
    return 'dispatch' as const;
  }

  prepare(binding: ChatBinding, params: Record<string, unknown>) {
    const path = this.paths.get(binding);
    const cwd = trusted(binding);
    if (!path || !cwd || binding.provider !== params.provider || !cliEnabled(binding.provider)) return false;
    if (params.model !== undefined && !validCliModel(params.model)) return false;
    if (binding.cliOptionPending) return false;
    if (binding.provider === 'gemini') {
      const sandbox = binding.geminiSandbox === true;
      if (this.changingIdle || binding.sandboxRejected
        || (params.geminiSandbox !== undefined && params.geminiSandbox !== sandbox)) return false;
      params.geminiSandbox = sandbox;
    }
    // OMP exposes native model roles through the mode selector. Only its
    // separate approval option controls tool permissions.
    if (binding.provider === 'omp') {
      const approval = binding.ompApprovalMode ?? 'default';
      if (params.ompApprovalMode !== undefined && params.ompApprovalMode !== approval) return false;
      params.ompApprovalMode = approval;
    } else if (params.permissionMode !== undefined && params.permissionMode !== binding.mode) return false;
    if (binding.provider === 'dsh') {
      if (binding.dshEndpoint !== JSON.stringify([params.dshHost, params.dshPort])) return false;
      const preset = binding.dshPreset ?? '';
      if (!validPreset(preset) || (params.dshPreset !== undefined && params.dshPreset !== preset)) return false;
      params.dshPreset = preset;
    }
    if (params.attachments) {
      const images = claudeAttachments(params.attachments);
      if (!images || images.some(image => image.vscodeContent)) return false;
      params.attachments = images;
    }
    if (params.reasoningEffort && !['low','medium','high','xhigh','max'].includes(String(params.reasoningEffort))) return false;
    delete params.codexFastMode;
    delete params.agent;
    Object.assign(params, { cliPath: path, cwd, workspacePath: cwd, permissionMode: binding.mode });
    return true;
  }
}
