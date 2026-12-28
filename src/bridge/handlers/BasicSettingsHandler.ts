import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import { isSupportedUiLanguage } from '../../language';
import { MIN_NODE_MAJOR_VERSION } from '../../nodeRequirements';
import { requestObject } from '../services/chatRequest';
import { saveSelectionActions, selectionActionsEnabled } from '../services/selectionActionsSetting';
import { trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { globalPath, saveBasicPath } from '../services/basicSettingsPaths';
import { evidenceOwner } from '../services/PageChannel';
import { HistoryRecovery } from '../services/HistoryRecovery';
import type { SettingsStore } from '../services/SettingsStore';
import type { ChatBinding } from '../services/ChatSessions';
import type { BridgeMessage } from '../types';
import { callWindowFunction, postJson } from './helpers';

type Grant = { revision: string; before: string };
type Job = { view: vscode.Webview; requestId: string; controller: AbortController };

export class BasicSettingsHandler {
  private readonly history: HistoryRecovery;
  private readonly grants = new WeakMap<vscode.Webview, Grant>();
  private job?: Job;

  constructor(context: vscode.ExtensionContext, private readonly store: SettingsStore,
    private readonly statusBar: (enabled: boolean) => void,
    private readonly views: () => Iterable<vscode.Webview>) {
    this.history = new HistoryRecovery(context);
  }

  handle(message: BridgeMessage, binding: ChatBinding): Promise<boolean> | undefined {
    if (message.event === 'basic_settings') return this.receive(message, binding);
  }

  release(view: vscode.Webview) {
    if (this.job?.view === view) this.job.controller.abort();
    this.grants.delete(view);
  }

  private snapshot(binding: ChatBinding) {
    const store = this.store;
    return {
      ...this.history.options,
      selectionActionsEnabled: selectionActionsEnabled(binding.workspace),
      sendShortcut: store.getSendShortcut(), streamingEnabled: store.getStreamingEnabled(),
      autoOpenFileEnabled: store.getAutoOpenFileEnabled(), statusBarWidgetEnabled: store.getStatusBarWidgetEnabled(),
      commitGenerationEnabled: store.getCommitGenerationEnabled(),
      permissionDialogTimeoutSeconds: store.getPermissionDialogTimeoutSeconds(),
      language: store.getUserLanguage().language, ideTheme: store.getIdeTheme().isDark ? 'dark' : 'light',
      editorFontConfig: store.getEditorFontConfig(),
      uiFontConfig: store.getUiFontConfig(false), codeFontConfig: store.getCodeFontConfig(false),
      nodePath: globalPath('nodePath'), minNodeVersion: MIN_NODE_MAJOR_VERSION,
      claudeConfigDir: globalPath('claudeConfigDir'), claudeCliPath: store.getClaudeCliPath(),
      workingDirectory: binding.cwd,
    };
  }

  private async receive(message: BridgeMessage, binding: ChatBinding) {
    const { webview: view } = message;
    const data = requestObject(message.content);
    const { key, requestId, revision, value } = data ?? {};
    if (typeof key !== 'string' || typeof requestId !== 'string' || !/^[\w-]{1,96}$/.test(requestId)) return false;
    if (key === 'cancel') {
      if (this.job?.view === view && this.job.requestId === requestId) this.job.controller.abort();
      return true;
    }
    const reply = { type: 'basic_settings_result', key, requestId };
    const owner = evidenceOwner(view);
    const live = () => !!owner && binding.page.view === view && owner === evidenceOwner(view);
    const fail = (reason: string) => {
      if (live()) void view.postMessage({ ...reply, ok: false, reason });
      return false;
    };
    try {
      if (!message.confirmed || !live()) return fail('invalid');
      let result: string | boolean = true;
      if (key !== 'read') {
        const grant = this.grants.get(view);
        if (!grant || grant.revision !== revision || this.job) return fail('conflict');
        const controller = new AbortController();
        const current = () => live() && !controller.signal.aborted && this.grants.get(view) === grant
          && !!trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted)
          && JSON.stringify(this.snapshot(binding)) === grant.before;
        if (!current()) return fail(vscode.workspace.isTrusted ? 'conflict' : 'untrusted');
        this.job = { view, requestId, controller };
        const timer = setTimeout(() => controller.abort(), 24000);
        try {
          result = await this.write(message, key, value, binding.workspace, current, controller.signal);
          if (!result || !live() || controller.signal.aborted) return fail('cancelled');
        } finally {
          clearTimeout(timer);
          controller.abort();
          this.job = undefined;
        }
        // Native configuration events also cover changes from the VS Code settings editor.
        if (key !== 'selectionActionsEnabled') this.publish(key, view);
      }
      const values = this.snapshot(binding);
      const next = randomUUID();
      this.grants.set(view, { revision: next, before: JSON.stringify(values) });
      void view.postMessage({ ...reply, ok: true, values, revision: next,
        nodeVersion: typeof result === 'string' ? result : undefined });
      return true;
    } catch {
      return fail('failed');
    }
  }

  private async write(message: BridgeMessage, key: string, value: unknown, workspace: string,
    current: () => boolean, signal: AbortSignal) {
    const content = JSON.stringify({ [key]: value });
    const store = this.store;
    if (key === 'nodePath' || key === 'claudeCliPath' || key === 'claudeConfigDir' || key === 'uiFont' || key === 'codeFont') {
      return saveBasicPath(key, value, store, workspace, current, signal);
    }
    if (key === 'loadHistoryOnStartup' || key === 'historyLoadTimeoutSeconds' || key === 'sessionGitRepositoryMatchingEnabled') {
      const event = key === 'loadHistoryOnStartup' ? 'set_load_history_on_startup'
        : key === 'historyLoadTimeoutSeconds' ? 'set_history_load_timeout' : 'set_session_git_repository_matching_enabled';
      return await this.history.preference({ ...message, event, content }) === true;
    }
    if (key === 'language' && typeof value === 'string' && (!value || isSupportedUiLanguage(value))) {
      await (value ? store.setUserLanguage(value) : store.clearUserLanguage());
    } else if (key === 'permissionDialogTimeoutSeconds' && typeof value === 'number'
      && Number.isInteger(value) && value >= 30 && value <= 3600) {
      await store.setPermissionDialogTimeoutSeconds(content);
    } else if (key === 'sendShortcut' && (value === 'enter' || value === 'cmdEnter')) {
      await store.setSendShortcut(content);
    } else if (typeof value === 'boolean') {
      switch (key) {
        case 'selectionActionsEnabled': return saveSelectionActions(workspace, value);
        case 'streamingEnabled': await store.setStreamingEnabled(content); break;
        case 'autoOpenFileEnabled': await store.setAutoOpenFileEnabled(content); break;
        case 'statusBarWidgetEnabled': await store.setStatusBarWidgetEnabled(content); this.statusBar(value); break;
        case 'commitGenerationEnabled': await store.setCommitGenerationEnabled(content); break;
        default: return false;
      }
    } else return false;
    return true;
  }

  private publish(key: string, origin: vscode.Webview) {
    const store = this.store;
    const font = key === 'uiFont' ? store.getUiFontConfig() : key === 'codeFont' ? store.getCodeFontConfig() : undefined;
    for (const view of this.views()) {
      if (!evidenceOwner(view)) continue;
      if (view !== origin) void view.postMessage({ type: 'basic_settings_changed' });
      if (font) callWindowFunction(view, key === 'uiFont' ? 'applyUiFontConfig' : 'applyCodeFontConfig', font);
      if (key === 'language') callWindowFunction(view, 'applyIdeaLanguageConfig', store.resolveLanguageConfig());
      if (key === 'sendShortcut') postJson(view, 'update_send_shortcut', { sendShortcut: store.getSendShortcut() });
      if (key === 'streamingEnabled') postJson(view, 'update_streaming_enabled', { streamingEnabled: store.getStreamingEnabled() });
      if (key === 'autoOpenFileEnabled') postJson(view, 'update_auto_open_file_enabled', { autoOpenFileEnabled: store.getAutoOpenFileEnabled() });
      if (key === 'permissionDialogTimeoutSeconds') callWindowFunction(view, 'updatePermissionDialogTimeout', {
        permissionDialogTimeoutSeconds: store.getPermissionDialogTimeoutSeconds(),
      });
    }
  }
}
