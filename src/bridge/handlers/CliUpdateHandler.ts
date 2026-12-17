import { realpathSync } from 'fs';
import { homedir } from 'os';
import * as vscode from 'vscode';
import { probeCli } from '../../cli/cliProbe';
import { getCliToolDefinition } from '../../cli/cliTools';
import { probeCodex } from '../../codexCliIntegrity';
import { NodeDetector } from '../../nodeDetector';
import type { BridgeMessage, RuntimeProviderId } from '../types';
import type { ChatBinding, ChatSessions } from '../services/ChatSessions';
import { requestObject } from '../services/chatRequest';
import { inWorkspace, trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { CliUpdateService, stableVersion, supportsUpdates, type UpdateOffer } from '../services/CliUpdateService';
import { CodexHomebrew } from '../services/CodexHomebrew';
import { callWindowFunction } from './helpers';

function updates(context: vscode.ExtensionContext) {
  const offline = process.env.CCGUI_OFFLINE === '1' || !!process.env.CCGUI_OFFLINE_PREVIEW;
  async function probe(id: RuntimeProviderId) {
    if (offline && (id !== 'codex' || !process.env.CODEX_BIN
      || !inWorkspace(realpathSync(homedir()), realpathSync(process.env.CODEX_BIN)))) return;
    const node = NodeDetector.find(context);
    if (!node) return;
    if (id === 'codex') {
      const cli = await probeCodex(context.extensionPath, node);
      if (!cli.preview && cli.version) return {
        version: cli.version, path: cli.command?.length === 1 ? cli.command[0] : undefined,
      };
      return;
    }
    const tool = getCliToolDefinition(id);
    if (!tool) return;
    const status = await probeCli(tool.id, node, context.extensionPath);
    if (status.installed && status.version) return { version: status.version };
  }
  // The isolated acceptance profile can demonstrate the notice and guide,
  // but must never resolve a real installation or query the public registry.
  if (offline) return new CliUpdateService(probe, new CodexHomebrew([]),
    async name => name === '@openai/codex' ? process.env.CCGUI_OFFLINE_CODEX_LATEST : undefined);
  return new CliUpdateService(probe);
}

async function confirmUpdate(offer: UpdateOffer, current: () => boolean) {
  const { currentVersion, latestVersion } = offer.result;
  const zh = vscode.env.language.startsWith('zh');
  const action = zh ? '更新' : 'Update';
  const message = zh ? '确认通过 Homebrew 更新 Codex CLI？' : 'Update Codex CLI with Homebrew?';
  const detail = currentVersion + ' → ' + latestVersion + '\n' + offer.source?.prefix
    + (zh ? '\n请先结束其他窗口和终端中的 Codex 任务。' : '\nFinish Codex tasks in other windows and terminals first.');
  return new Promise<boolean>(resolve => {
    const answer = vscode.window.showWarningMessage(message, { modal: true, detail }, action);
    const deadline = Date.now() + 60_000;
    const watch = setInterval(() => {
      if (Date.now() >= deadline || !current()) finish(false);
    }, 500);
    function finish(accepted: boolean) {
      clearInterval(watch);
      resolve(accepted);
    }
    answer.then(choice => finish(choice === action && Date.now() < deadline), () => finish(false));
  });
}

type OfferRecord = { offer?: UpdateOffer; attempts: Set<string> };

export class CliUpdateHandler {
  readonly supportedEvents = ['check_cli_update', 'install_cli_update'];
  private readonly offers = new WeakMap<vscode.Webview, OfferRecord>();

  constructor(context: vscode.ExtensionContext, private readonly sessions: ChatSessions,
    private readonly active: (binding: ChatBinding) => boolean, private readonly service = updates(context)) {}

  handle(message: BridgeMessage, binding: ChatBinding) {
    if (!this.supportedEvents.includes(message.event)) return;
    const { event, content, webview } = message;
    const data = requestObject(content);
    if (!data || !supportsUpdates(data.id) || typeof data.requestId !== 'string'
      || !/^[a-zA-Z0-9_-]{1,100}$/.test(data.requestId)) return false;
    const { id, requestId } = data;
    const current = () => this.sessions.get(webview) === binding && binding.provider === id
      && !!trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
    if (event === 'check_cli_update') {
      if (typeof data.manual !== 'boolean' || Object.keys(data).length !== 3) return false;
      return this.check(webview, id, requestId, data.manual, current);
    }
    if (!message.confirmed || !stableVersion(data.currentVersion) || !stableVersion(data.latestVersion)
      || Object.keys(data).length !== 4) return false;
    const record = this.offers.get(webview);
    const offer = record?.offer;
    const notify = (status: string, version?: string) => {
      if (this.sessions.get(webview) === binding) callWindowFunction(webview, 'onCliUpdateInstall',
        { id, requestId, status, version });
    };
    if (!current() || id !== 'codex' || !record || !offer?.source || record.attempts.has(requestId)
      || record.attempts.size >= 32 || offer.result.currentVersion !== data.currentVersion
      || offer.result.latestVersion !== data.latestVersion) return false;
    record.attempts.add(requestId);
    const owns = () => this.offers.get(webview) === record && current();
    void this.service.install(offer, () => confirmUpdate(offer, owns), owns, () => this.busy(), notify)
      .then(result => {
        if (result.status === 'updated') notify(result.status, result.version);
        else notify(result.status);
      }, () => notify('failed'));
    // Immediate receipt acknowledges dispatch only. Final status follows
    // the original request and page, including long-running brew downloads.
    return true;
  }

  private async check(view: vscode.Webview, id: RuntimeProviderId, requestId: string,
    manual: boolean, current: () => boolean) {
    const record: OfferRecord = { attempts: new Set() };
    if (!current()) {
      callWindowFunction(view, 'onCliUpdateCheck', { id, requestId, result: null });
      return false;
    }
    this.offers.set(view, record);
    record.offer = await this.service.check(id, manual).catch(() => undefined);
    if (this.offers.get(view) !== record) return false;
    if (!current()) record.offer = undefined;
    callWindowFunction(view, 'onCliUpdateCheck', { id, requestId, result: record.offer?.result ?? null });
    return !!record.offer;
  }

  private busy() {
    for (const binding of this.sessions.pages) {
      if (binding.provider === 'codex' && (this.active(binding) || binding.followUpId
        || this.sessions.ids(binding, true).length)) return true;
    }
    return false;
  }
}
