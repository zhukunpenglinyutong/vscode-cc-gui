import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { homedir } from 'os';
import * as cp from 'child_process';
import { BridgeContext, BridgeHandler, BridgeMessage } from '../types';
import type { ChatBinding } from '../services/ChatSessions';
import type { SessionSuppliers } from '../services/SessionSuppliers';
import { requestObject } from '../services/chatRequest';
import { trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { ProviderStore } from '../services/ProviderStore';
import { ConfigError } from '../services/configTransaction';
import { isRecord, jsonObject } from '../services/codemossJsonStore';
import { validProviderId, type ProviderChange, type ProviderKind } from '../services/providerChanges';
import { callWindowFunction, parseJson, postJson } from './helpers';
import { NodeDetector } from '../../nodeDetector';

function parseChange(event: string, data: Record<string, unknown>): ProviderChange {
  if (event === 'save_imported_providers') {
    if (!Array.isArray(data.providers) || !data.providers.length || !data.providers.every(isRecord)) {
      throw new ConfigError('No valid providers selected.');
    }
    return { action: 'import', providers: data.providers };
  }
  if (event === 'revoke_codex_local_config_authorization') {
    const fallbackId = data.fallbackProviderId ?? '';
    if (typeof fallbackId !== 'string') throw new ConfigError('Invalid fallback provider ID.');
    return { action: 'revoke', fallbackId };
  }
  if (event.startsWith('sort_')) {
    if (!Array.isArray(data.orderedIds) || !data.orderedIds.every(validProviderId)) {
      throw new ConfigError('Invalid provider order.');
    }
    return { action: 'sort', ids: data.orderedIds };
  }
  const id = data.id;
  if (!validProviderId(id)) throw new ConfigError('Invalid provider ID.');
  if (event.startsWith('switch_')) return { action: 'switch', id };
  if (event.startsWith('delete_')) return { action: 'delete', id };
  if (event.startsWith('add_')) {
    const provider = event === 'add_codex_provider' ? { ...data, createdAt: data.createdAt ?? Date.now() } : data;
    return { action: 'add', id, provider };
  }
  if (!event.startsWith('update_') || !isRecord(data.updates)) throw new ConfigError('Invalid provider update.');
  return { action: 'update', id, provider: data.updates };
}

export class ProviderHandler implements BridgeHandler {
  // Separate entry point: no legacy global mutations or complete provider
  // records are reachable from the preview's conversation picker.
  static session(message: BridgeMessage, binding: ChatBinding, service: SessionSuppliers, busy: boolean) {
    const { event, content, webview } = message;
    const data = requestObject(content);
    if (!data || typeof data.requestId !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(data.requestId)) return false;
    const { requestId, provider, supplierId, sessionId, bindingToken, thinkingEnabled } = data;
    if (provider !== 'claude' && provider !== 'codex') return false;
    const respond = (result: object) => callWindowFunction(webview, 'onSessionSuppliers', { requestId, provider, ...result });
    try {
      if (provider !== binding.provider || webview !== binding.page.view
        || !trustedClaudeDirectory(binding.workspace,binding.cwd,vscode.workspace.isTrusted)) throw new Error('invalid_owner');
      if (event === 'get_session_suppliers') respond(service.menu(binding,busy));
      else {
        if (event !== 'set_session_supplier' || !validProviderId(supplierId)
          || (thinkingEnabled !== undefined && typeof thinkingEnabled !== 'boolean')
          || typeof bindingToken !== 'string' || (sessionId !== null && typeof sessionId !== 'string')) {
          throw new Error('invalid_choice');
        }
        respond(service.menu(binding,busy,{ id:supplierId, token:bindingToken, session:sessionId, thinkingEnabled }));
      }
      return true;
    } catch {
      respond({ error:'supplier_unavailable' });
      return false;
    }
  }

  readonly supportedEvents = [
    'get_providers',
    'get_current_claude_config',
    'get_active_provider',
    'add_provider',
    'update_provider',
    'delete_provider',
    'switch_provider',
    'sort_providers',
    'open_file_chooser_for_cc_switch',
    'preview_cc_switch_import',
    'save_imported_providers',
    'get_codex_providers',
    'get_current_codex_config',
    'get_active_codex_provider',
    'add_codex_provider',
    'update_codex_provider',
    'delete_codex_provider',
    'switch_codex_provider',
    'sort_codex_providers',
    'revoke_codex_local_config_authorization',
  ] as const;

  private readonly store: ProviderStore;

  constructor(private readonly context: BridgeContext) {
    this.store = new ProviderStore(context.extensionContext);
  }

  async handle({ event, content, webview }: BridgeMessage): Promise<boolean> {
    if (!this.supportedEvents.some(supported => event === supported)) return false;
    if (event === 'open_file_chooser_for_cc_switch' || event === 'preview_cc_switch_import') {
      await this.openCcSwitchFilePicker(webview);
      return true;
    }
    const kind = event.includes('codex') ? 'codex' : 'claude';
    const write = !event.startsWith('get_');
    let requestId: string | undefined;
    try {
      if (!write) {
        this.read(event, webview);
        return true;
      }
      const data = jsonObject(content, 'provider request');
      if (typeof data.requestId === 'string') requestId = data.requestId;
      this.store.apply(kind, parseChange(event, data));
    } catch (error) {
      const message = error instanceof ConfigError ? error.message : 'Cannot access the provider configuration.';
      if (write) postJson(webview, 'provider_write_result', { requestId, success: false, error: message });
      else postJson(webview, 'provider_read_error', { kind, error: message });
      if (write && !requestId) this.postBackendNotification(webview, 'error', 'Provider configuration', message);
      return true;
    }
    postJson(webview, 'provider_write_result', { requestId, success: true });
    this.refresh(kind, webview);
    return true;
  }

  private read(event: string, webview: vscode.Webview): void {
    switch (event) {
      case 'get_providers':
        return postJson(webview, 'providers_updated', this.store.getClaudeProviders());
      case 'get_active_provider':
        return postJson(webview, 'active_provider_updated', this.store.getActiveClaudeProvider());
      case 'get_current_claude_config':
        return callWindowFunction(webview, 'updateCurrentClaudeConfig', this.store.getActiveClaudeProvider()?.settingsConfig ?? {});
      case 'get_codex_providers':
        return postJson(webview, 'update_codex_providers', this.store.getCodexProviders());
      case 'get_active_codex_provider':
        return postJson(webview, 'update_active_codex_provider', this.store.getActiveCodexProvider());
      case 'get_current_codex_config':
        if (!this.store.isCodexLocalConfigAuthorized()) {
          throw new ConfigError('Authorize local Codex configuration before reading it.');
        }
        return postJson(webview, 'update_current_codex_config', this.store.codexSettings.getCurrentConfig());
    }
  }

  private refresh(kind: ProviderKind, webview: vscode.Webview): void {
    try {
      this.read(kind === 'claude' ? 'get_providers' : 'get_codex_providers', webview);
      this.read(kind === 'claude' ? 'get_active_provider' : 'get_active_codex_provider', webview);
    } catch {
      postJson(webview, 'provider_read_error', { kind, error: 'Provider saved. Refresh to load current settings.' });
    }
  }

  private async openCcSwitchFilePicker(webview: vscode.Webview): Promise<void> {
    const defaultDbPath = path.join(homedir(), '.cc-switch', 'cc-switch.db');
    if (fs.existsSync(defaultDbPath)) {
      this.previewCcSwitchDb(defaultDbPath, webview);
      return;
    }

    const uris = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: {
        'cc-switch database or JSON': ['db', 'sqlite', 'sqlite3', 'json'],
        'SQLite database': ['db', 'sqlite', 'sqlite3'],
        'JSON': ['json'],
      },
      title: 'Select cc-switch database or config.json',
    });

    if (!uris || uris.length === 0) {
      this.postBackendNotification(webview, 'info', '', 'No file selected');
      return;
    }

    const selectedPath = uris[0].fsPath;
    if (/\.(db|sqlite|sqlite3)$/i.test(selectedPath)) {
      this.previewCcSwitchDb(selectedPath, webview);
      return;
    }

    this.previewCcSwitchJson(selectedPath, webview);
  }

  private previewCcSwitchDb(dbPath: string, webview: vscode.Webview): void {
    try {
      const nodePath = NodeDetector.find(this.context.extensionContext);
      if (!nodePath) {
        throw new Error('Node.js executable was not found. Configure ccGui.nodePath and try again.');
      }

      const scriptPath = path.join(this.context.extensionContext.extensionPath, 'ai-bridge', 'read-cc-switch-db.js');
      if (!fs.existsSync(scriptPath)) {
        throw new Error(`cc-switch import script was not found: ${scriptPath}`);
      }

      const output = cp.execFileSync(nodePath, [scriptPath, dbPath], {
        cwd: path.dirname(scriptPath),
        encoding: 'utf8',
        timeout: 10000,
      });
      const parsed = parseJson<{ success?: boolean; providers?: unknown[]; error?: string }>(output, {});
      if (!parsed.success) {
        throw new Error(parsed.error || 'cc-switch database import failed');
      }

      postJson(webview, 'import_preview_result', { providers: Array.isArray(parsed.providers) ? parsed.providers : [] });
    } catch {
      this.postBackendNotification(webview, 'error', 'Import failed', 'Cannot read the provider export. Check the format and file permissions.');
    }
  }

  private previewCcSwitchJson(filePath: string, webview: vscode.Webview): void {
    try {
      const raw = fs.readFileSync(filePath, 'utf8');
      const config = jsonObject(raw, 'provider export');
      const providers = Array.isArray(config.providers)
        ? config.providers
        : Array.isArray(config.configs)
          ? config.configs
          : [];
      postJson(webview, 'import_preview_result', { providers });
    } catch {
      this.postBackendNotification(webview, 'error', 'Import failed', 'Cannot read the provider export. Check the format and file permissions.');
    }
  }

  private postBackendNotification(webview: vscode.Webview, type: 'info' | 'success' | 'warning' | 'error', title: string, message: string): void {
    postJson(webview, 'backend_notification', { type, title, message });
  }

}
