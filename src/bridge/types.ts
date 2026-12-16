import type * as vscode from 'vscode';
import type { RuntimeProviderId } from '../cli/cliTools';

export type Reply = (success: boolean, code?: string) => void;
export interface BridgeMessage {
  reply?: Reply;
  turnId?: string;
  confirmed?: boolean;
  event: string;
  content: string;
  webview: vscode.Webview;
}

export interface BridgeHandler {
  readonly supportedEvents: readonly string[];
  handle(message: BridgeMessage): Promise<boolean> | boolean;
}

export type { RuntimeProviderId };

export interface BridgeCallbacks {
  setActiveProvider(provider: RuntimeProviderId, webview: vscode.Webview): void;
  getActiveProvider(webview: vscode.Webview): RuntimeProviderId;
  getMode(webview: vscode.Webview): string | undefined;
  setEffort(effort: string, webview: vscode.Webview): void;
  directoryChanged(webview: vscode.Webview): void;
  setSelectedModel(model: string, webview: vscode.Webview): void;
  playSound(content: string): void;
  sendToBridge(event: string, content: string, webview: vscode.Webview, message?: BridgeMessage): boolean | Promise<boolean>;
  sendDaemonRequest(event: string, method: string, params: Record<string, unknown>, webview: vscode.Webview): void;
  pushPermissionModeLive(mode: string, webview: vscode.Webview): void;
  loadHistoryData(provider: string, webview: vscode.Webview): void;
  deepSearchHistory(provider: string, webview: vscode.Webview): void;
  transition(content: string, load: boolean, webview: vscode.Webview, reply?: Reply): Promise<void>;
  deleteHistorySession(content: string, webview: vscode.Webview): Promise<void>;
  deleteHistorySessions(content: string, webview: vscode.Webview): Promise<void>;
  exportHistorySession(content: string, webview: vscode.Webview): void;
  updateHistoryTitle(content: string, webview: vscode.Webview): Promise<boolean>;
  deleteHistoryTitle(content: string, webview: vscode.Webview): void;
  toggleFavoriteSession(content: string, webview: vscode.Webview): void;
  loadSubagentSession(content: string, webview: vscode.Webview): void;
  loadSubagentStatuses(content: string, webview: vscode.Webview): void;
  convertToCliSession(content: string, webview: vscode.Webview): void;
  getUsageStatistics(content: string, webview: vscode.Webview): void;
  writeClipboard(content: string): Promise<void>;
  readClipboard(webview: vscode.Webview): Promise<void>;
  getActiveFile(webview: vscode.Webview): void;
  refreshSlashCommands(webview: vscode.Webview): void;
  listRuntimeContextItems(query?: string): unknown[];
  pageStatus(event: string, content: string, webview: vscode.Webview): boolean;
  frontendReady(webview: vscode.Webview): void;
  createNewTab(webview: vscode.Webview): void;
  tabLoadingChanged(content: string, webview: vscode.Webview): void;
  tabStatusChanged(content: string, webview: vscode.Webview): void;
  updateStatusBarWidgetEnabled(enabled: boolean): void;
  restartBridgeDaemon(): void;
  getBridgeProcessPid(webview: vscode.Webview): number | undefined;
  getBridgeProcessPids(): ReadonlySet<number>;
}

export interface BridgeContext {
  readonly extensionContext: vscode.ExtensionContext;
  readonly log: vscode.OutputChannel;
  getWorkspacePath(): string;
  callbacks: BridgeCallbacks;
}
