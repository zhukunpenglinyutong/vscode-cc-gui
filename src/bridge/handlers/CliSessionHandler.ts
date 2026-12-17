import * as vscode from 'vscode';
import { cliEnabled, getCliToolDefinition, validCliModel, type CliToolId } from '../../cli/cliTools';
import { cliEnvironment, probeCli } from '../../cli/cliProbe';
import { NodeDetector } from '../../nodeDetector';
import type { ChatBinding, ChatSessions } from '../services/ChatSessions';
import { isSend } from '../services/ChatSessions';
import { claudeAttachments, trustedClaudeDirectory } from '../services/ClaudeRuntime';
import type { CliRuntime } from '../services/CliRuntime';
import type { BridgeMessage } from '../types';
import { callWindowArgs, callWindowFunction } from './helpers';

const quotaEvents = new Map([
  ['get_grok_plan_usage', 'updateGrokPlanUsage'],
  ['get_omp_plan_usage', 'updateOmpPlanUsage'],
  ['get_gemini_plan_usage', 'updateGeminiPlanUsage'],
]);

function trusted(binding: ChatBinding) {
  return trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
}

export class CliSessionHandler {
  private readonly quotaJobs = new WeakMap<ChatBinding, symbol>();
  private readonly paths = new WeakMap<ChatBinding, string>();
  constructor(private readonly context: vscode.ExtensionContext, private readonly sessions: ChatSessions,
    private readonly runtime: CliRuntime) {}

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
  }

  environment(binding: ChatBinding) {
    const path = this.paths.get(binding);
    if (!path || !cliEnabled(binding.provider) || getCliToolDefinition(binding.provider)?.runtime !== 'daemon') return;
    return cliEnvironment(binding.provider, path);
  }

  restore(binding: ChatBinding) {
    callWindowFunction(binding.page.view, 'applyBackendTabState', {
      provider: binding.provider, model: binding.model, permissionMode: binding.mode,
    });
  }

  private async quota(binding: ChatBinding, message: BridgeMessage, callback: string) {
    const { provider, model } = binding;
    const { content, webview } = message;
    if (!cliEnabled(provider) || !getCliToolDefinition(provider)?.quota
      || message.event !== 'get_' + provider + '_plan_usage') return false;
    if (provider === 'gemini' && !/^\d{1,16}$/.test(content)) return false;
    if (provider === 'omp' && content !== model) return false;
    const token = Symbol();
    this.quotaJobs.set(binding, token);
    const current = () => this.sessions.get(webview) === binding && this.quotaJobs.get(binding) === token
      && (provider !== 'omp' || binding.model === model);
    const path = this.paths.get(binding) ?? await this.verify(binding, provider);
    if (!current()) return false;
    if (path) this.bind(binding, path);
    const result = await this.runtime.quota(binding, path ?? '');
    if (!current()) return false;
    this.quotaJobs.delete(binding);
    if (provider === 'gemini') callWindowArgs(webview, callback, [content, JSON.stringify(result)]);
    else callWindowFunction(webview, callback, result);
    return true;
  }

  handle(message: BridgeMessage, binding: ChatBinding) {
    const { provider } = binding;
    const { event, content, confirmed } = message;
    if (!cliEnabled(provider) || !trusted(binding)) return;
    const quota = quotaEvents.get(event);
    if (quota) return this.quota(binding, message, quota);
    if (event === 'set_provider') return content === provider;
    if (event === 'set_model') {
      if (!validCliModel(content)) return false;
      binding.model = content;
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
    if (params.permissionMode !== undefined && params.permissionMode !== binding.mode) return false;
    if (params.attachments) {
      const images = claudeAttachments(params.attachments);
      if (!images || images.some(image => image.vscodeContent)) return false;
      params.attachments = images;
    }
    if (params.reasoningEffort && !['low','medium','high','xhigh','max'].includes(String(params.reasoningEffort))) return false;
    delete params.codexFastMode;
    delete params.agent;
    if (binding.provider !== 'dsh') delete params.dshPreset;
    Object.assign(params, { cliPath: path, cwd, workspacePath: cwd, permissionMode: binding.mode });
    return true;
  }
}
