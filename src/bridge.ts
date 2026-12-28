import { ManagedSdkHandler } from './bridge/handlers/ManagedSdkHandler';
import { AdvancedSettingsHandler } from './bridge/handlers/AdvancedSettingsHandler';
import { EcosystemSettingsHandler } from './bridge/handlers/EcosystemSettingsHandler';
import { BasicSettingsHandler } from './bridge/handlers/BasicSettingsHandler';
import { selectionActionsSetting } from './bridge/services/selectionActionsSetting';
import { ProviderSettingsHandler } from './bridge/handlers/ProviderSettingsHandler';
import { ProviderBackupHandler } from './bridge/handlers/ProviderBackupHandler';
import { HooksHandler } from './bridge/handlers/HooksHandler';
import { MarkdownReviews } from './bridge/services/MarkdownReviews';
import { notifyChat, playChatSound, revealChat } from './bridge/services/ChatNotifications';
import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as cp from 'child_process';
import { NodeDetector } from './nodeDetector';
import { callWindowArgs, callWindowFunction, postMode } from './bridge/handlers/helpers';
import { applyPageStatus } from './bridge/services/pageStatus';
import { isValidSessionId } from './bridge/services/historyEntrypoint';
import { isRecord } from './bridge/services/fileUndoPlan';
import { MessageDispatcher } from './bridge/MessageDispatcher';
import type { BridgeContext, BridgeMessage, Reply } from './bridge/types';
import { CodexRuntime } from './bridge/services/CodexRuntime';
import { CodexPreferences } from './bridge/services/CodexPreferences';
import { CodexHistory } from './bridge/services/CodexHistory';
import { ClaudeStream } from './bridge/services/ClaudeStream';
import { DaemonPool, type DaemonPacket } from './bridge/services/DaemonPool';
import { chatRequest, transitionTarget } from './bridge/services/chatRequest';
import { SessionSuppliers, supplierForTurn } from './bridge/services/SessionSuppliers';
import { ProviderHandler } from './bridge/handlers/ProviderHandler';
import { SettingsHandler } from './bridge/handlers/SettingsHandler';
import { AgentHandler } from './bridge/handlers/AgentHandler';
import { PromptHandler } from './bridge/handlers/PromptHandler';
import { FileHandler } from './bridge/handlers/FileHandler';
import { McpServerHandler } from './bridge/handlers/McpServerHandler';
import { McpMarketplaceHandler } from './bridge/handlers/McpMarketplaceHandler';
import { SkillHandler } from './bridge/handlers/SkillHandler';
import { DependencyHandler } from './bridge/handlers/DependencyHandler';
import { SessionHandler } from './bridge/handlers/SessionHandler';
import { HistoryHandler, PreviewHistoryHandler } from './bridge/handlers/HistoryHandler';
import { PermissionHandler } from './bridge/handlers/PermissionHandler';
import { DiffHandler } from './bridge/handlers/DiffHandler';
import { ClipboardHandler } from './bridge/handlers/ClipboardHandler';
import { WindowEventHandler } from './bridge/handlers/WindowEventHandler';
import { PromptEnhancerHandler } from './bridge/handlers/PromptEnhancerHandler';
import { NodeProcessHandler } from './bridge/handlers/NodeProcessHandler';
import { contextDialogId, ContextUsage } from './bridge/services/ContextUsage';
import { ContextMeter, type MeterSource } from './bridge/services/ContextMeter';
import { ContextUsageHandler } from './bridge/handlers/ContextUsageHandler';
import { ClaudePlanUsageHandler } from './bridge/handlers/ClaudePlanUsageHandler';
import { RewindHandler } from './bridge/handlers/RewindHandler';
import { UndoFileHandler } from './bridge/handlers/UndoFileHandler';
import { LocalUsageHandler, UsageStatisticsHandler } from './bridge/handlers/UsageStatisticsHandler';
import { TokenTrackerHandler } from './bridge/handlers/TokenTrackerHandler';
import { CustomModelPricingHandler } from './bridge/handlers/CustomModelPricingHandler';
import { RuntimeContextService } from './bridge/services/RuntimeContextService';
import { previewRoute, restoreClaudeOptions } from './bridge/handlers/ClaudePreviewHandler';
import { canRequestUltracode, prepareClaudeRuntime, resolveWorkspaceDirectory, trustedClaudeDirectory } from './bridge/services/ClaudeRuntime';
import { claudeConfigDirectory, captureClaudeConfig, freezeClaudeConfig, bindClaudeConfig, boundClaudeConfig } from './bridge/services/claudeConfigDirectory';
import { HistoryRecovery, type HistorySnapshot } from './bridge/services/HistoryRecovery';
import { HistoryTurns } from './bridge/services/HistoryTurns';
import { HistoryService } from './bridge/services/HistoryService';
import { ChatSessions, inputKey, isSend, type ChatBinding, type BindingTarget } from './bridge/services/ChatSessions';
import { UsageStatisticsService, mergeMeasurement, type TurnMeasurement } from './bridge/services/UsageStatisticsService';
import { ClaudePlanUsageService } from './bridge/services/ClaudePlanUsageService';
import { FileUndoService } from './bridge/services/FileUndoService';
import { sendErrorText } from './bridge/services/sendError';
import { DiffService } from './bridge/services/DiffService';
import { PermissionIpcService } from './bridge/services/PermissionIpcService';
import { ProviderStore } from './bridge/services/ProviderStore';
import { SlashCommandService } from './bridge/services/SlashCommandService';
import { SettingsStore } from './bridge/services/SettingsStore';
import {
  formatActiveFileSelectionInfo,
  shouldSyncActiveFileToWebview,
} from './bridge/activeFileSync';
import { sanitizeUserMessagePayload } from './bridge/services/userMessageSanitizer';
import type { SessionTemplate } from './sessionTemplate';
import type { RuntimeProviderId } from './bridge/types';
import { commonCliBinDirs } from './cli/cliBinDirs';
import { cliEnabled, isCliOnlyProvider, validCliModel } from './cli/cliTools';
import { CliSessionHandler } from './bridge/handlers/CliSessionHandler';
import { CliRuntime } from './bridge/services/CliRuntime';
import { CliUpdateHandler } from './bridge/handlers/CliUpdateHandler';
import { CliStatusHandler } from './bridge/handlers/CliStatusHandler';
import { CliModelsHandler } from './bridge/handlers/CliModelsHandler';
import { DshHostHandler } from './bridge/handlers/DshHostHandler';
import { createDebugGatedOutputChannel } from './debugOutputChannel';
import {
  formatNodeRequirementError,
  isNodeVersionSupported,
  readNodeVersion,
} from './nodeRequirements';
import { dedupeTextChunks } from './bridge/services/textChunkDedupe';

import { QueueRecoveryHandler } from './bridge/handlers/QueueRecoveryHandler';
import { SideQuestionHandler } from './bridge/handlers/SideQuestionHandler';

type CreateTabCallback = (source: vscode.Webview) => void;

const CCG_USER_INPUT_BY_SESSION_KEY = 'ccg.userInputBySession';

export class BridgeServer {
  private _createTabCallback?: CreateTabCallback;
  private readonly _daemons = new DaemonPool(
    owner => this._startBridge(owner),
    (packet, owner) => {
      if (!owner) {
        if (packet.id) this._handleInternalTextRequestLine(packet);
        return;
      }
      if (packet.type === 'daemon' && packet.event === 'ready') owner.page.runtimeReady();
      else if (this._preview && owner.provider === 'codex') this._codex.packet(owner, packet);
      else if (this._preview && isCliOnlyProvider(owner.provider)) this._cli.packet(owner, packet);
      else if (this._sideQuestions?.packet(owner, packet)) return;
      else if (this._preview && this._claudeStream.packet(owner, packet)) return;
      else if (packet.type === 'daemon' ? owner.titleRequest === packet.id
        : this._sessions.request(packet.id)?.binding === owner) this._handleDaemonLine(packet);
    },
    owner => this._daemonExited(owner),
  );
  private _queues?: QueueRecoveryHandler;
  private _sideQuestions?: SideQuestionHandler;
  private _cliRuntime?: CliRuntime;
  private get _cli() {
    return this._cliRuntime ??= new CliRuntime(this._daemons, this.context.extensionPath,
      () => NodeDetector.find(this.context), binding => this._permissionIpc.daemonEnvironment(binding),
      packet => this._handleDaemonLine(packet),
      payload => DshHostHandler.cancelSession(this.context, payload));
  }
  private _cliHandler?: CliSessionHandler;
  private get _cliSession() {
    return this._cliHandler ??= new CliSessionHandler(this.context, this._sessions, this._cli,
      binding => this._daemons.release(binding));
  }
  private _cliModels?: CliModelsHandler;
  private _cliUpdates?: CliUpdateHandler;
  private _native?: CodexRuntime;
  private get _codex() {
    return this._native ??= new CodexRuntime(this._sessions, this._daemons, this.context.extensionPath,
      () => NodeDetector.find(this.context), () => this._claudeStream.nextSequence(),
      (data, referencesOnly) => this._runtimeContext.enrichSendParams(data, {
        includeEditorContext: !referencesOnly && this._settingsStore.getAutoOpenFileEnabled(),
      }), () => this._settingsStore.getPermissionDialogTimeoutSeconds() * 1000,
      this._fileUndo, this._diffService, () => this._providerStore.isCodexLocalConfigAuthorized(),
      new CodexPreferences(this.context.workspaceState, this._settingsStore));
  }
  private _reviews?: MarkdownReviews;
  get reviews() {
    return this._reviews ??= new MarkdownReviews(this._sessions, async (binding, id, signal) => {
      const service = this._historyFor(binding.page.view);
      if (isCliOnlyProvider(binding.provider)) return service.readCliPreview(binding,id,signal);
      return binding.provider === 'codex' ? service.readCodexPreview(this._codexHistory, binding, id, signal)
        : service.readClaudePreview(id,signal);
    });
  }

  private _historyHandler?: PreviewHistoryHandler;
  private get _previewHistory() {
    return this._historyHandler ??= new PreviewHistoryHandler(
      binding => !!trustedClaudeDirectory(binding.workspace,binding.cwd,vscode.workspace.isTrusted),
      view => this._historyFor(view), () => this._codexHistory);
  }
  private _nativeHistory?: CodexHistory;
  private get _codexHistory() {
    return this._nativeHistory ??= new CodexHistory(this._codex.call,
      (binding, id) => this._codex.ownedElsewhere(binding, id),
      () => vscode.workspace.isTrusted && this.recovery.options.sessionGitRepositoryMatchingEnabled,
      binding => {
        const { vscTitles, favorites } = this._historyFor(binding.page.view).annotations('codex').read();
        return id => {
          const name = vscTitles[id];
          return { ...(name && { name }), hasCustomTitle: !!name,
            isFavorited: !!favorites[id], favoritedAt: favorites[id]?.favoritedAt };
        };
      });
  }
  private _meter?: ContextMeter;
  private get contextMeter() { return this._meter ??= new ContextMeter(this._usageStatistics); }
  private _stream?: ClaudeStream;
  private get _claudeStream() {
    return this._stream ??= new ClaudeStream(this._sessions, {
      control: (binding, packet) => this._daemons.control(binding, packet),
      idle: binding => this._daemons.idle(binding),
      write: (binding, packet) => this._daemons.write(binding, packet, false),
      measure: (id, value, source) => this._recordMeasurement(id, value, source),
      context: (binding, used, maxTokens) => this._usageStatistics.postUsageUpdate(binding.page.view, used,
        { maxTokens, provider:binding.provider, model:binding.model }),
      observe: (binding, requestId, message) => this._fileUndo.observe({
        webview: binding.page.view, provider: binding.provider, sessionId: binding.sessionId, requestId,
      }, message),
      quota: info => this._claudePlanUsage.cacheRateLimitInfo(info),
      suppressNotification: id => this._suppressTaskCompletionNotification.add(id),
    });
  }
  private _bridgePath: string;
  private _workspacePath: string;
  private _webview?: vscode.Webview;
  /** All live CC GUI webviews (sidebar + editor tabs) for multi-window routing. */
  private _recovery?: HistoryRecovery;
  private get recovery() { return this._recovery ??= new HistoryRecovery(this.context); }
  private _supplierService?: SessionSuppliers;
  private get suppliers() {
    return this._supplierService ??= new SessionSuppliers(this.context);
  }
  private readonly _sessions = new ChatSessions(binding => {
    if (this._preview && binding.supplierId) {
      try { this.suppliers.claimed(binding); }
      catch { callWindowArgs(binding.page.view,'addToast',['Could not save the supplier. Verify it before reopening this chat.', 'error']); }
    }
    if (this._preview && binding.provider === 'dsh') void this._cliSession.savePreset(binding, binding.dshPreset ?? '');
    if (this._preview) void this.recovery.remember(binding);
  });
  private _log: vscode.OutputChannel;
  /** Underlying OutputChannel — never monkey-patched. */
  private _rawLog: vscode.OutputChannel;
  private _logAppendLine: (value: string) => void;
  private _logAppend: (value: string) => void;
  private _debugLogEnabled = false;
  private _configListener?: vscode.Disposable;
  private _reqIdToUserInputAsTyped = new Map<string, string>();
  private readonly _dispatcher: MessageDispatcher;
  private readonly _statusBarItem: vscode.StatusBarItem;
  private _statusBarWidgetEnabled = true;
  private _latestAssistantPreview = new Map<string, string>();
  private _suppressTaskCompletionNotification = new Set<string>();
  private _textRequestResolvers = new Map<string, {
    resolve(value: string): void;
    reject(reason?: unknown): void;
    chunks: string[];
    timeout: ReturnType<typeof setTimeout>;
    onProgress?: (partial: string) => void;
  }>();
  private readonly _runtimeContext: RuntimeContextService;
  private readonly _historyService: HistoryService;
  private readonly _scopedHistory = new WeakMap<ChatBinding, HistoryService>();
  private _settingsHandlers?: Array<{
    handle(message: BridgeMessage, binding: ChatBinding): Promise<boolean> | undefined;
    release(view: vscode.Webview): void;
  }>;
  private _localUsage?: LocalUsageHandler;
  private readonly _usageStatistics: UsageStatisticsService;
  private readonly _claudePlanUsage: ClaudePlanUsageService;
  private readonly _diffService: DiffService;
  private readonly _fileUndo = new FileUndoService(webview => this._sessions.get(webview)?.cwd ?? '');
  private readonly _permissionIpc: PermissionIpcService;
  private readonly _providerStore: ProviderStore;
  private readonly _slashCommands: SlashCommandService;
  private readonly _settingsStore: SettingsStore;
  /** Buffer of assistant blocks accumulated during a streaming turn, keyed by request id. */
  constructor(private readonly context: vscode.ExtensionContext, private readonly _preview = false) {
    // Gate via a facade + flag. Do NOT replace OutputChannel.appendLine with a
    // no-op: VS Code reuses named channels across reloads, so a previous no-op
    // patch could be captured as the "real" writer and silence logs forever
    // until the switch was toggled after a full channel recreate.
    const gated = createDebugGatedOutputChannel(
      'CC GUI',
      () => this._debugLogEnabled,
      (name) => vscode.window.createOutputChannel(name),
    );
    this._rawLog = gated.raw;
    this._log = gated.log;
    this._logAppendLine = gated.forceAppendLine;
    this._logAppend = gated.forceAppend;
    // Keep the channel alive with the extension host (and avoid accidental GC/dispose races).
    context.subscriptions.push(this._rawLog);
    this._applyDebugLogSetting(false);
    this._configListener = vscode.workspace.onDidChangeConfiguration((e) => {
      if (this._settingsHandlers && e.affectsConfiguration(selectionActionsSetting)) {
        for (const { page } of this._sessions.pages) void page.view.postMessage({ type: 'basic_settings_changed' });
      }
      if (e.affectsConfiguration('ccGui.enableDebugLog')) {
        this._applyDebugLogSetting(true);
        // Keep webview toggle in sync when changed from VS Code Settings UI.
        if (this._webview) {
          const enabled =
            vscode.workspace.getConfiguration('ccGui').get<boolean>('enableDebugLog') === true;
          callWindowFunction(this._webview, 'updateEnableDebugLog', { enableDebugLog: enabled });
        }
      }
    });
    this._bridgePath = path.join(context.extensionPath, 'ai-bridge', 'daemon.js');
    this._workspacePath = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '';
    this._statusBarWidgetEnabled = context.globalState.get<boolean>('ccg.status_bar_widget_enabled', true);
    this._statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 100);
    this._statusBarItem.command = 'ccGui.newSession';
    this._statusBarItem.tooltip = 'CC GUI';
    context.subscriptions.push(this._statusBarItem);
    this._updateStatusBarItem('Idle');
    this._runtimeContext = new RuntimeContextService(() => this._workspacePath, this._log);
    this._historyService = new HistoryService(this.context, this._log, (webview, functionName, payload) => {
      callWindowFunction(webview, functionName, payload);
    }, () => this._workspacePath, (provider, sessionId) => {
      return this._sessions.busy(provider, sessionId);
    }, this._preview ? claudeConfigDirectory : undefined);
    this._usageStatistics = new UsageStatisticsService(this.context, () => this._workspacePath);
    this._claudePlanUsage = new ClaudePlanUsageService(
      undefined,
      undefined,
      (line) => this._log.appendLine(line),
    );
    this._diffService = new DiffService(
      // The daemon edits files under the *effective* working directory, which
      // may differ from workspaceFolders[0] — issue #3: diff/undo broke when a
      // custom working directory was configured.
      webview => this._sessions.get(webview)?.cwd ?? this._workspacePath,
      context.subscriptions,
    );
    this._permissionIpc = new PermissionIpcService(
      this._log,
      id => {
        const request = this._sessions.request(id);
        if (!request?.chat || request.phase !== 'running') return;
        const { webview, panelId, generation } = request.binding;
        return { webview, bindingId: panelId + '-' + generation };
      },
      this.context.globalState,
      () => this._settingsStore.getPermissionDialogTimeoutSeconds(),
      raw => this._sessions.get(raw)?.page.view,
      this._preview,
    );
    this._settingsStore = new SettingsStore(context);
    this._providerStore = new ProviderStore(context);
    this._slashCommands = new SlashCommandService(
      () => this._workspacePath,
      () => this.getActiveProvider(),
      this._log,
      () => this._providerStore.isCodexLocalConfigAuthorized(),
      this._preview ? claudeConfigDirectory : undefined,
    );
    context.subscriptions.push(this._runtimeContext, this._permissionIpc);
    this._dispatcher = this._createDispatcher();
    if (this._preview && vscode.window.onDidChangeActiveColorTheme) {
      context.subscriptions.push(vscode.window.onDidChangeActiveColorTheme(({ kind }) => {
        const isDark = kind === vscode.ColorThemeKind.Dark || kind === vscode.ColorThemeKind.HighContrast;
        for (const { page } of this._sessions.pages) callWindowFunction(page.view, 'onIdeThemeChanged', { isDark });
      }));
    }

    // Sync active file context when editor changes
    context.subscriptions.push(
      vscode.window.onDidChangeActiveTextEditor(e => this._pushActiveFile(e)),
      vscode.window.onDidChangeTextEditorSelection(e => {
        if (e.textEditor === vscode.window.activeTextEditor) {
          this._pushActiveFile(e.textEditor);
        }
      }),
      vscode.workspace.onDidChangeWorkspaceFolders(() => {
        this._changeWorkspace(vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? '');
      })
    );
  }

  onCreateTab(cb: CreateTabCallback) {
    this._createTabCallback = cb;
  }

  async insertIntoChat(text: string) {
    if (!this._webview) await vscode.commands.executeCommand('ccGui.mainView.focus');
    this._sessions.get(this._webview)?.page.command({ type: 'callback', name: 'insertCodeSnippetAtCursor', args: [text] });
  }

  isFocusEvent(webview: vscode.Webview, event: unknown) {
    return isRecord(event) && event.type === 'focus' && this._sessions.get(webview)?.page.accepts(event.epoch);
  }

  /** Capture the current document before the native title prompt yields. */
  capturePage(webview: vscode.Webview) {
    return this._sessions.get(webview)?.page.view;
  }

  renameTab(webview: vscode.Webview, title: string) {
    const binding = this._sessions.get(webview);
    if (!binding) return;
    binding.titleSource = 'manual';
    binding.title = title;
    binding.page.setTitle?.(title);
  }

  getActiveProvider(webview = this._webview): RuntimeProviderId {
    return this._sessions.get(webview)?.provider ?? 'claude';
  }

  getSelectedModel(): string {
    return this._sessions.get(this._webview)?.model ?? '';
  }

  getPermissionMode(): string {
    return this._sessions.get(this._webview)?.mode ?? 'default';
  }

  getReasoningEffort(): string {
    return this._sessions.get(this._webview)?.effort ?? this.context.globalState.get<string>('ccg.reasoning_effort') ?? '';
  }

  getEffectiveWorkingDirectory(): string {
    return this._sessions.get(this._webview)?.cwd ?? this._settingsStore.getWorkingDirectoryPayload(this._workspacePath).effectiveWorkingDir;
  }

  requestAiText(
    provider: 'claude' | 'codex',
    prompt: string,
    options: {
      model?: string;
      disableThinking?: boolean;
      streaming?: boolean;
      onProgress?: (partial: string) => void;
    } = {},
  ): Promise<string> {
    const id = String(++this._reqId);
    if (this._preview) return Promise.reject(new Error('This preview only supports bound Claude chats.'));
    const method = provider === 'codex' ? 'codex.send' : 'claude.send';
    const effectiveWorkingDirectory = this.getEffectiveWorkingDirectory();
    const params: Record<string, unknown> = {
      workspacePath: effectiveWorkingDirectory || this._workspacePath,
      cwd: effectiveWorkingDirectory,
      message: prompt,
      text: prompt,
      permissionMode: 'default',
      streaming: options.streaming ?? Boolean(options.onProgress),
      disableThinking: options.disableThinking ?? true,
    };
    if (provider === 'codex') {
      params.sandboxMode = this._settingsStore.getCodexSandboxMode();
    }
    if (options.model) {
      params.model = options.model;
    }

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this._textRequestResolvers.delete(id);
        this._daemons.write(undefined, { id: String(++this._reqId), method: 'abort', params: { targetRequestIds: [id] } }, false);
        if (!this._textRequestResolvers.size) this._daemons.idle(undefined);
        reject(new Error('AI text request timed out'));
      }, 120000);
      this._textRequestResolvers.set(id, {
        resolve,
        reject,
        chunks: [],
        timeout,
        onProgress: options.onProgress,
      });
      if (!this._daemons.write(undefined, { id, method, params })) {
        clearTimeout(timeout);
        this._textRequestResolvers.delete(id);
        reject(new Error('AI bridge unavailable. Check Node.js settings.'));
      }
    });
  }

  private _historyFor(webview: vscode.Webview): HistoryService {
    const owner = this._sessions.get(webview);
    if (!this._preview || !owner || owner.cwd === this._workspacePath) return this._historyService;
    const existing = this._scopedHistory.get(owner);
    if (existing) return existing;
    const service = new HistoryService(this.context, this._log, callWindowFunction,
      () => fs.realpathSync(owner.cwd), (provider, id) => this._sessions.busy(provider, id), claudeConfigDirectory);
    this._scopedHistory.set(owner, service);
    return service;
  }

  private _createDispatcher(): MessageDispatcher {
    const bridgeContext: BridgeContext = {
      extensionContext: this.context,
      log: this._log,
      getWorkspacePath: () => this._workspacePath,
      callbacks: {
        setActiveProvider: (provider, webview) => {
          const binding = this._sessions.get(webview);
          if (binding && binding.provider !== provider) {
            const next = this._switch(binding, provider, { initialProvider: true });
            this._refreshSlashCommands(next.page.view);
          }
        },
        getActiveProvider: webview => this.getActiveProvider(webview),
        getMode: webview => this._sessions.get(webview)?.mode,
        setSelectedModel: (model, webview) => {
          const binding = this._sessions.get(webview);
          if (binding) binding.model = model;
          if (binding?.webview === this._webview) this._updateStatusBarItem();
        },
        setEffort: (effort, webview) => {
          const binding = this._sessions.get(webview);
          if (binding) binding.effort = effort;
        },
        directoryChanged: webview => {
          const binding = this._sessions.get(webview);
          const { effectiveWorkingDir: cwd } = this._settingsStore.getWorkingDirectoryPayload(this._workspacePath);
          if (binding && binding.cwd !== cwd) this._switch(binding, binding.provider, { cwd });
        },
        playSound: (content) => {
          playChatSound(content);
        },
        sendToBridge: (event, content, webview, message) => this._sendToBridge(event, content, webview, message),
        sendDaemonRequest: (event, method, params, webview) => {
          this._sendDaemonRequest(event, method, params, webview);
        },
        pushPermissionModeLive: (mode, webview) => {
          const binding = this._sessions.get(webview);
          if (binding) this._pushPermissionModeLive(mode, binding);
        },
        loadHistoryData: (provider, webview) => {
          this._historyFor(webview).loadHistoryData(provider, webview);
        },
        deepSearchHistory: (provider, webview) => {
          this._historyFor(webview).deepSearchHistory(provider, webview);
        },
        transition: (content, load, webview, reply) => this._transition(content, load, webview, reply),
        deleteHistorySession: (content, webview) => this._historyService.deleteHistorySession(content, webview),
        deleteHistorySessions: (content, webview) => this._historyService.deleteHistorySessions(content, webview),
        exportHistorySession: (content, webview) => {
          this._historyService.exportHistorySession(content, webview);
        },
        updateHistoryTitle: async (content, webview) => {
          const result = await this._historyFor(webview).updateHistoryTitle(content, webview);
          if (!result) return false;
          if (result.title && result.sessionId === this._sessions.get(webview)?.sessionId) this.renameTab(webview, result.title);
          return true;
        },
        deleteHistoryTitle: (content, webview) => {
          this._historyService.deleteHistoryTitle(content, webview);
        },
        toggleFavoriteSession: (content, webview) => {
          this._historyService.toggleFavoriteSession(content, webview);
        },
        loadSubagentSession: (content, webview) => {
          this._historyService.loadSubagentSession(content, webview);
        },
        loadSubagentStatuses: (content, webview) => {
          this._historyService.loadSubagentStatuses(content, webview);
        },
        convertToCliSession: (content, webview) => {
          this._historyService.convertToCliSession(content, webview);
        },
        getUsageStatistics: (content, webview) => {
          this._getUsageStatistics(content, webview);
        },
        writeClipboard: (content) => Promise.resolve(vscode.env.clipboard.writeText(content)),
        readClipboard: (webview) => this._readClipboard(webview),
        getActiveFile: (webview) => this._pushActiveFile(vscode.window.activeTextEditor, webview),
        refreshSlashCommands: (webview) => {
          this._refreshSlashCommands(webview);
        },
        listRuntimeContextItems: (query) => this._runtimeContext.listItems(query),
        pageStatus: (event, content, webview) => {
          const binding = this._sessions.get(webview);
          if (binding?.turns && event.startsWith('history_')) {
            const ok = binding.turns.acknowledge(binding, event, content);
            if (ok) this.recovery.rendered(binding);
            return ok;
          }
          if (!binding || !applyPageStatus(binding, event, content)) return false;
          if (event === 'sync_loading_state' && binding.webview === this._webview) this._updateStatusBarItem();
          return true;
        },
        frontendReady: (webview) => {
          this._handleFrontendReady(webview);
        },
        createNewTab: webview => this._createTabCallback?.(webview),
        tabLoadingChanged: (content, webview) => {
          if (this._sessions.get(webview)?.webview === this._webview) this._handleTabLoadingChanged(content);
        },
        tabStatusChanged: (content, webview) => {
          if (this._sessions.get(webview)?.webview === this._webview) this._handleTabStatusChanged(content);
        },
        updateStatusBarWidgetEnabled: (enabled) => {
          this._updateStatusBarWidgetEnabled(enabled);
        },
        restartBridgeDaemon: () => {
          this._restartBridgeDaemon();
        },
        getBridgeProcessPid: webview => {
          const owner = this._sessions.get(webview);
          return owner && this._daemons.pid(owner);
        },
        getBridgeProcessPids: () => this._daemons.pids(),
      },
    };

    const dispatcher = new MessageDispatcher();
    dispatcher.register(new WindowEventHandler(bridgeContext));
    dispatcher.register(new PermissionHandler(this._permissionIpc, (webview, mode) => {
      const binding = this._sessions.get(webview);
      if (!binding) return;
      this._pushPermissionModeLive(mode, binding);
      if (this._preview) return restoreClaudeOptions(binding);
      postMode(webview, binding.provider, mode);
    }));
    dispatcher.register(new SessionHandler(bridgeContext));
    dispatcher.register(new HistoryHandler(bridgeContext));
    dispatcher.register(new DiffHandler(this._diffService));
    dispatcher.register(new ClipboardHandler(bridgeContext));
    dispatcher.register(new PromptEnhancerHandler(bridgeContext, this._settingsStore));
    dispatcher.register(new NodeProcessHandler(bridgeContext));
    dispatcher.register(new ContextUsageHandler(bridgeContext));
    dispatcher.register(new RewindHandler(bridgeContext));
    dispatcher.register(new UndoFileHandler(this._fileUndo, this._preview ? view => this._sessions.get(view) : undefined));
    dispatcher.register(new UsageStatisticsHandler(bridgeContext));
    dispatcher.register(new ClaudePlanUsageHandler(bridgeContext, this._claudePlanUsage));
    dispatcher.register(new TokenTrackerHandler(bridgeContext));
    dispatcher.register(new CustomModelPricingHandler(bridgeContext));
    dispatcher.register(new ProviderHandler(bridgeContext));
    dispatcher.register(new SettingsHandler(bridgeContext, this._settingsStore));
    dispatcher.register(new AgentHandler(bridgeContext));
    dispatcher.register(new PromptHandler(bridgeContext));
    dispatcher.register(new FileHandler(bridgeContext, webview => this._sessions.get(webview)?.cwd ?? ''));
    dispatcher.register(new McpServerHandler(bridgeContext));
    dispatcher.register(new McpMarketplaceHandler(bridgeContext));
    dispatcher.register(new SkillHandler(bridgeContext));
    dispatcher.register(new DependencyHandler(bridgeContext));
    dispatcher.register(new CliStatusHandler(bridgeContext));
    this._cliModels = new CliModelsHandler(bridgeContext);
    dispatcher.register(this._cliModels);
    dispatcher.register(new DshHostHandler(bridgeContext));
    this._log.appendLine(`[BRIDGE] Registered ${dispatcher.getHandlerCount()} modular handlers`);
    return dispatcher;
  }

  setWebview(webview: vscode.Webview) {
    this._webview = webview;
    this.registerWebview(webview);
    this._permissionIpc.start();
    this._updateStatusBarItem();
    this.pushLanguageConfig(webview);
    this._pushActiveFile(vscode.window.activeTextEditor, webview);
  }

  registerWebview(webview: vscode.Webview, template?: SessionTemplate, setTitle?: (title: string) => void,
    source?: vscode.Webview): string {
    const { effectiveWorkingDir: cwd } = this._settingsStore.getWorkingDirectoryPayload(this._workspacePath);
    const binding = this._sessions.register(webview, this._workspacePath, cwd,
      this._state('reasoning_effort', ''), template, source);
    if (setTitle) binding.page.setTitle = setTitle;
    return binding.panelId;
  }

  restorePage(webview: vscode.Webview, state: unknown, reopen = false) {
    const binding = this._sessions.get(webview);
    if (!this._preview || !binding || binding.sessionId || binding.generation !== 1) return;
    const item = this.recovery.bookmark(binding, state);
    if (!item || (isCliOnlyProvider(item.provider) && !cliEnabled(item.provider))) return;
    const page = binding.provider === item.provider ? binding
      : this._sessions.replace(binding, item.provider, { initialProvider:true });
    page.resumeId = item.id;
    page.explicitResume = reopen;
    void this.recovery.remember(page);
    return item.provider;
  }

  hideWebview(webview: vscode.Webview) {
    const binding = this._sessions.get(webview);
    if (binding) this._localUsage?.pause(binding.page.view);
  }

  unregisterWebview(webview: vscode.Webview) {
    const binding = this._sessions.get(webview);
    const interrupted = binding && this._preview ? this._sessions.interruptedChat(binding) : undefined;
    if (binding) this._release(binding);
    this._sessions.close(webview);
    if (this._webview === webview) this._webview = undefined;
    return interrupted;
  }

  reopenChat(closed: Pick<ChatBinding, 'panelId' | 'sessionId' | 'provider'>) {
    const workspace = this._workspacePath;
    const { effectiveWorkingDir: cwd } = this._settingsStore.getWorkingDirectoryPayload(workspace);
    const state = { ccguiPanel: closed.panelId };
    const item = this.recovery.bookmark({ workspace, cwd }, state);
    if (!item || item.provider !== closed.provider || item.id !== closed.sessionId) return;
    for (const binding of this._sessions.pages) {
      if (binding.workspace === workspace && binding.cwd === cwd && binding.provider === item.provider
        && binding.sessionId === item.id && revealChat(binding.webview, binding.page.view)) return 'revealed';
    }
    return state;
  }

  private _release(binding: ChatBinding) {
    binding.cancelTransition?.();
    this._localUsage?.release(binding.page.view);
    this._settingsHandlers?.forEach(handler => handler.release(binding.page.view));
    this._reviews?.release(binding);
    if (this._preview && isCliOnlyProvider(binding.provider)) this._historyFor(binding.page.view).cli.invalidate(binding.page.view);
    this._cliModels?.release(binding.page.view);
    this._cliRuntime?.release(binding);
    this._native?.dispose(binding);
    this._stream?.release(binding);
    this._queues?.release(binding);
    this._sideQuestions?.release(binding);
    this._daemons.release(binding);
    for (const id of this._sessions.ids(binding)) this._finishRequest(id);
    this._permissionIpc.releaseWebview(binding.webview);
    binding.page.endTurn(true);
  }

  private _switch(binding: ChatBinding, provider: RuntimeProviderId, target: BindingTarget = {}) {
    this._release(binding);
    const next = this._sessions.replace(binding, provider, target);
    if (binding.title) next.page.setTitle?.('');
    if (next.workspace !== binding.workspace || next.cwd !== binding.cwd) {
      next.page.command({ type: 'workspace_changed' });
    }
    if (binding.webview === this._webview) this._updateStatusBarItem();
    return next;
  }

  private _changeWorkspace(workspace: string) {
    if (workspace === this._workspacePath) return;
    this._workspacePath = workspace;
    const { effectiveWorkingDir: cwd } = this._settingsStore.getWorkingDirectoryPayload(workspace);
    for (const binding of this._sessions.pages) {
      const next = this._switch(binding, binding.provider, { workspace, cwd });
      if (this._preview && next.provider === 'codex') this._codex.options(next);
    }
  }

  /** Effective language config for HTML injection / webview bootstrap. */
  supportsUltracode() {
    return canRequestUltracode(this._settingsStore.getClaudeCliPath());
  }

  getLanguageConfig() {
    return this._settingsStore.resolveLanguageConfig();
  }

  /** Push language to an already-loaded webview (and seed pending if JS not ready yet). */
  pushLanguageConfig(webview?: vscode.Webview): void {
    const target = webview ?? this._webview;
    if (!target) {
      return;
    }
    callWindowFunction(target, 'applyIdeaLanguageConfig', this._settingsStore.resolveLanguageConfig());
  }

  async handleWebviewMessage(message: unknown, webview: vscode.Webview) {
    const binding = this._sessions.get(webview);
    if (!binding || !isRecord(message)) return;
    if (message.type === 'page_open') {
      const previous = binding.page.view;
      this._sessions.open(binding, message.epoch);
      if (previous !== binding.page.view) {
        this._queues?.release(binding);
        this._sideQuestions?.release(binding);
        this._localUsage?.release(previous);
        this._settingsHandlers?.forEach(handler => handler.release(previous));
      }
      if (this._preview && isCliOnlyProvider(binding.provider) && previous !== binding.page.view) {
        this._cliModels?.release(previous);
        this._scopedHistory.get(binding)?.cli.invalidate(previous);
      }
      return;
    }
    const incoming = binding.page.decode(message);
    if (!incoming) return;
    if (this._preview) {
      if (message.epoch === undefined || (incoming.confirmed && message.revision === undefined)) {
        return incoming.reply?.(false, 'missing_identity');
      }
      try {
        this._settingsHandlers ??= [
          new ProviderBackupHandler(this._providerStore), new HooksHandler(this.context),
          new ProviderSettingsHandler(this.context, this._providerStore, (provider, id, source) =>
            this.suppliers.defaultChanged(this._sessions, provider, id, source, binding => this._native?.supplierChanged(binding))),
          new EcosystemSettingsHandler(this.context),
          new ManagedSdkHandler(this.context, () => Array.from(this._sessions.pages).some(owner =>
            owner.provider === 'claude' && (!!owner.followUpId || this._sessions.ids(owner, true).length > 0))),
          new AdvancedSettingsHandler(this.context,this._settingsStore),
          new BasicSettingsHandler(this.context, this._settingsStore,
            enabled => this._updateStatusBarWidgetEnabled(enabled),
            () => Array.from(this._sessions.pages, owner => owner.page.view)),
        ];
        for (const handler of this._settingsHandlers) {
          const action = handler.handle(incoming, binding);
          if (action !== undefined) return incoming.reply?.(await action);
        }
        if (incoming.event === 'queue_recovery') {
          const handler = this._queues ??= new QueueRecoveryHandler(this.context);
          const ok = handler.handle(incoming, binding);
          return incoming.reply?.(ok);
        }
        if (incoming.event === 'ask_side_question' || incoming.event === 'cancel_side_question') {
          const handler = this._sideQuestions ??= new SideQuestionHandler(this._daemons, this._sessions);
          const ok = handler.handle(incoming, binding, this._settingsStore.getClaudeCliPath(), this._settingsStore.getStreamingEnabled());
          return incoming.reply?.(ok);
        }
        if (incoming.event === 'chat_process') {
          const ok = await NodeProcessHandler.session(incoming, binding, this._daemons);
          return incoming.reply?.(ok, ok ? 'accepted' : 'refresh_processes');
        }
        const usage = (this._localUsage ??= new LocalUsageHandler(this.context)).handle(incoming);
        if (usage !== undefined) return incoming.reply?.(await usage);
        if (incoming.event === 'get_session_suppliers' || incoming.event === 'set_session_supplier') {
          const busy = !!binding.followUpId || this._sessions.ids(binding, true).length > 0;
          const previous = binding.supplierId;
          const ok = ProviderHandler.session(incoming,binding,this.suppliers,busy);
          if (ok && binding.provider === 'codex' && (incoming.event === 'set_session_supplier' || previous !== binding.supplierId)) {
            this._native?.supplierChanged(binding);
          }
          return incoming.reply?.(ok);
        }
        const updates = this._cliUpdates ??= new CliUpdateHandler(this.context, this._sessions, owner => !!this._native?.busy(owner));
        const update = updates.handle(incoming, binding);
        if (update !== undefined) return incoming.reply?.(await update);
        if (isCliOnlyProvider(binding.provider)) {
          const action = this._cliSession.handle(incoming, binding);
          if (action !== undefined) {
            const accepted = await action;
            if (accepted !== 'dispatch') return incoming.reply?.(accepted);
          }
        }
        const setting = this.recovery.preference(incoming);
        if (setting !== undefined) return incoming.reply?.(await setting);
        if (incoming.event === 'cancel_restored_history') return incoming.reply?.(this.recovery.cancel(binding,incoming.content));
        if (incoming.event === 'load_restored_history') return incoming.reply?.(await this._resume(binding));
        if (isSend(incoming.event) && binding.resumeId) {
          // A continuation submitted during an explicit reopen must never start a different thread.
          if (binding.explicitResume) return incoming.reply?.(false, 'history_not_ready');
          this.recovery.supersede(binding);
        }
        const review = this.reviews.handle(incoming, binding);
        if (review !== undefined) return incoming.reply?.(await review);
        const history = this._previewHistory.handle(incoming,binding);
        if (history !== undefined) {
          const accepted = await history;
          return incoming.reply?.(accepted, accepted ? 'accepted' : 'stale_history');
        }
        if (binding.provider === 'codex') {
          if (incoming.event === 'codex_scan_skills') return incoming.reply?.(this._slashCommands.scanCodex(incoming, binding));
          if (this._codexHistory.supports(incoming.event)) {
            const trusted = trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
            return incoming.reply?.(!!trusted && await this._codexHistory.handle(incoming, binding));
          }
          const action = this._codex.handle(incoming, binding);
          if (action !== undefined) {
            const result = await action;
            return typeof result === 'string' ? incoming.reply?.(false, result) : incoming.reply?.(result);
          }
        }
        const result = previewRoute(incoming, binding, this._settingsStore.getClaudeCliPath(),
          !!binding.followUpId || this._sessions.ids(binding, true).length > 0);
        if (result !== 'dispatch') return incoming.reply?.(result, result ? 'accepted' : 'preview_unsupported');
      } catch {
        return incoming.reply?.(false, 'invalid_runtime_configuration');
      }
    }
    this._logBridgeEvent(incoming.event, incoming.content);
    if (incoming.event === 'debug_log') {
      if (incoming.content.includes('[UI_SEND_ERROR]')) this._forceLog('[WEBVIEW] UI_SEND_ERROR');
      incoming.reply?.(true);
      return;
    }
    await this._dispatcher.dispatch(incoming);
  }

  private _logBridgeEvent(event: string, content: string): void {
    // Even malformed payloads may contain credentials or full chat messages.
    this._log.appendLine(`[CCG_PARAMS] ${event} len=${content.length}`);
  }

  private _pushActiveFile(editor?: vscode.TextEditor, targetWebview?: vscode.Webview) {
    const webview = targetWebview ?? this._webview;
    if (!webview) return;
    // Respect "发送打开的文件路径" — when closed, do not auto-select files in ContextBar.
    if (!shouldSyncActiveFileToWebview(this._settingsStore.getAutoOpenFileEnabled())) {
      return;
    }
    if (!editor || editor.document.uri.scheme !== 'file') {
      return;
    }

    const filePath = editor.document.uri.fsPath;
    const sel = editor.selection;
    const startLine = sel.start.line + 1;
    const endLine = sel.end.line + 1;
    const selectionInfo = formatActiveFileSelectionInfo(
      filePath,
      startLine,
      endLine,
      sel.isEmpty,
    );

    webview.postMessage({ type: 'add_selection_info', content: selectionInfo });
  }

  private async _readClipboard(webview: vscode.Webview): Promise<void> {
    try {
      callWindowArgs(webview, 'onClipboardRead', [await vscode.env.clipboard.readText()]);
    } catch {
      callWindowArgs(webview, 'onClipboardRead', ['']);
    }
  }

  private _safeJson<T>(content: string, fallback: T): T {
    try {
      return JSON.parse(content) as T;
    } catch {
      return fallback;
    }
  }

  private _refreshSlashCommands(webview: vscode.Webview, notifyFailure = true): void {
    if (this._preview && !vscode.workspace.isTrusted) return;
    try {
      const binding = this._sessions.get(webview);
      this._slashCommands.refresh(webview, binding?.provider, this._preview ? binding : undefined);
    } catch {
      if (notifyFailure) callWindowArgs(webview, 'addToast', ['Check ccGui.claudeConfigDir and refresh commands.', 'error']);
    }
  }

  private _handleFrontendReady(webview: vscode.Webview): void {
    this._permissionIpc.start();
    // A page (re)load can silently drop the one-shot dialog-show injection;
    // replay pending dialogs (and unacknowledged closes) now that the page is ready.
    const binding = this._sessions.get(webview);
    if (!binding) return;
    if (this._preview && binding.provider === 'claude') restoreClaudeOptions(binding);
    if (this._preview && cliEnabled(binding.provider)) this._cliSession.restore(binding);
    binding.page.restore();
    if (this._preview && this.context.globalState.get('ccg.ui_font_config')) {
      callWindowFunction(binding.page.view, 'applyUiFontConfig', this._settingsStore.getUiFontConfig());
    }
    if (this._preview && this.context.globalState.get('ccg.code_font_config')) {
      callWindowFunction(binding.page.view, 'applyCodeFontConfig', this._settingsStore.getCodeFontConfig());
    }
    if (this._preview && binding.provider === 'codex') this._codex.restore(binding);
    else if (this._preview) this._claudeStream.restore(binding);
    this._meter?.restore(binding);
    binding.turns?.restore(binding);
    if (binding.resumeId && this.recovery.ready(binding)) void this._resume(binding);
    this._replayTitle(binding);
    this._permissionIpc.replayPendingDialogs(binding.webview);
    this._refreshSlashCommands(webview);
    postMode(webview, binding.provider, binding.mode);
    this._pushActiveFile(vscode.window.activeTextEditor, webview);
  }

  private _replayTitle(binding: ChatBinding) {
    if (!binding.sessionId || !binding.title) return;
    const callback = binding.titleSource === 'manual' ? 'restoreSessionTitle' : 'updateSessionTitle';
    callWindowArgs(binding.page.view, callback, [binding.sessionId, binding.title]);
  }

  private _readHistory(binding: ChatBinding, id: string, startup: boolean) {
    const service = this._historyFor(binding.page.view);
    return this.recovery.read(binding, startup, async signal => {
      if (!trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted)) {
        throw Object.assign(new Error('Workspace unavailable'), { code:'EACCES' });
      }
      if (binding.provider === 'claude') return service.readClaudePreview(id,signal);
      if (isCliOnlyProvider(binding.provider)) return service.readCliPreview(binding,id,signal);
      if (binding.provider === 'codex' && !this._codex.busy(binding)) {
        return service.readCodexPreview(this._codexHistory,binding,id,signal);
      }
    });
  }

  private async _resume(binding: ChatBinding) {
    const id = binding.resumeId;
    const view = binding.page.view;
    if (!id || binding.sessionId || this._sessions.ids(binding,true).length || binding.cancelTransition) return false;
    const config = binding.provider === 'claude' && captureClaudeConfig(this._settingsStore.getClaudeCliPath());
    const snapshot = await this._readHistory(binding,id,true);
    if (!snapshot || this._sessions.get(view) !== binding || binding.resumeId !== id
      || binding.sessionId || this._sessions.ids(binding,true).length) return false;
    if (config) freezeClaudeConfig(binding,config);
    binding.sessionId = id;
    binding.resumeId = undefined;
    binding.explicitResume = undefined;
    this._displayHistory(binding,snapshot,true,undefined,true);
    return true;
  }

  private _displayHistory(next: ChatBinding, history: HistorySnapshot, load: boolean, token?: string, startup = false) {
    if (load) {
      this.suppliers.restore(next);
      if (isCliOnlyProvider(next.provider) && history.model) next.model = history.model;
      this._historyFor(next.page.view).recordSessionId(next.sessionId, next.page.view, next.provider);
      next.turns = new HistoryTurns(history.rows);
    }
    if (history.title) {
      this.renameTab(next.page.view, history.title);
      if (history.generated) next.titleSource = 'generated';
    }
    const recent = next.turns?.recent ?? history.rows;
    if (next.provider === 'codex') {
      next.codexArchived = history.archived === true;
      this._codex.transcript(next).load(recent, token, startup);
      this._codex.options(next);
    } else this._claudeStream.load(next, recent, token, startup);
    if (startup) this._replayTitle(next);
    if (isCliOnlyProvider(next.provider)) this._cliSession.restore(next);
    next.turns?.restore(next);
  }

  private async _transition(content: string, load: boolean, webview: vscode.Webview, reply?: Reply) {
    const binding = this._sessions.get(webview);
    if (!binding) return reply?.(false, 'closed');
    const target = transitionTarget(content, load, binding.provider);
    const failed = (reason: string) => {
      if (this._preview && target?.token) callWindowArgs(webview, 'sessionTransitionFailed',
        ['Cannot open this conversation. Check pending work and refresh history before retrying.', target.token, reason]);
      reply?.(false, reason);
    };
    if (!target || (this._preview && isCliOnlyProvider(target.provider) && !cliEnabled(target.provider)) || (target.token && target.token === binding.previousToken)) {
      return failed('invalid_target');
    }
    if (this._preview) {
      if (load && target.provider !== binding.provider) return failed('wrong_provider');
      if (load && !target.token && binding.sessionId === target.sessionId) return reply?.(true, 'unchanged');
      if (target.provider === 'codex' || cliEnabled(target.provider)) {
        const { error } = resolveWorkspaceDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted);
        if (error) return failed(error);
      }
      if (binding.provider !== target.provider && this._sessions.hasWriter(binding)) return failed('busy');
      let cliPath: string | undefined;
      if (cliEnabled(target.provider)) {
        if (target.model !== undefined && !validCliModel(target.model)) return failed('invalid_model');
        if (!target.token || this._sessions.hasWriter(binding)) return failed('busy');
        cliPath = await this._cliSession.verify(binding, target.provider);
        if (!cliPath || this._sessions.get(webview) !== binding || this._sessions.hasWriter(binding)) return failed('cli_unavailable');
      }
      binding.cancelTransition?.();
      const config = target.provider === 'claude' && captureClaudeConfig(this._settingsStore.getClaudeCliPath());
      const history = !load ? { rows: [], title: '' } : await this._readHistory(binding,target.sessionId,false);
      if (!history || this._sessions.get(webview) !== binding
        || (target.provider === 'claude' && !config)) return failed('history_unavailable');
      if (binding.provider === 'codex' && (!await this._codex.release(binding)
        || this._sessions.get(webview) !== binding)) return failed('busy');
      reply?.(true);
      const next = this._switch(binding, target.provider, { sessionId: target.sessionId, cwd: binding.cwd, token: target.token });
      if (config) freezeClaudeConfig(next, config);
      if (cliPath) this._cliSession.bind(next, cliPath);
      next.previousToken = target.token;
      if (target.model) next.model = target.model;
      this._displayHistory(next,history,load,target.token);
      void this.recovery.remember(next);
      if (next.provider === 'claude' && binding.provider !== next.provider) restoreClaudeOptions(next);
      if (next.provider !== binding.provider) this._refreshSlashCommands(next.page.view);
      return;
    }
    binding.cancelTransition?.();
    let resolveCancel: () => void;
    const cancelled = new Promise<false>(resolve => { resolveCancel = () => resolve(false); });
    const cancel = () => {
      binding.cancelTransition = undefined;
      resolveCancel();
    };
    binding.cancelTransition = cancel;
    const commit = () => {
      if (this._sessions.get(webview) !== binding || binding.cancelTransition !== cancel) return;
      binding.cancelTransition = undefined;
      reply?.(true);
      const next = this._switch(binding, target.provider, target);
      next.previousToken = target.token;
      if (target.model) next.model = target.model;
      if (binding.provider !== next.provider) this._refreshSlashCommands(next.page.view);
      return next.page.view;
    };
    if (!load) {
      commit()?.postMessage({ type: 'session_id', content: '' });
      return;
    }
    const timer = setTimeout(cancel, 25000);
    try {
      const read = this._historyService.loadSession(target.sessionId, target.provider, webview, commit);
      if (!await Promise.race([read, cancelled])) failed('history_unavailable');
    } finally {
      clearTimeout(timer);
      if (binding.cancelTransition === cancel) binding.cancelTransition = undefined;
    }
  }

  private _handleTabLoadingChanged(content: string): void {
    try {
      const payload = JSON.parse(content);
      this._log.appendLine(`[BRIDGE] tab_loading_changed loading=${payload?.loading === true}`);
      this._updateStatusBarItem(payload?.loading === true ? 'Running' : 'Idle');
    } catch {
      this._log.appendLine(`[BRIDGE] invalid tab_loading_changed`);
    }
  }

  private _handleTabStatusChanged(content: string): void {
    try {
      const payload = JSON.parse(content);
      this._log.appendLine(`[BRIDGE] tab_status_changed`);
      if (typeof payload?.status === 'string' && payload.status.trim()) {
        this._updateStatusBarItem(payload.status.trim());
      }
    } catch {
      this._log.appendLine(`[BRIDGE] invalid tab_status_changed`);
    }
  }

  private _updateStatusBarWidgetEnabled(enabled: boolean): void {
    this._statusBarWidgetEnabled = enabled;
    this._updateStatusBarItem();
  }

  private _updateStatusBarItem(status?: string): void {
    if (!this._statusBarWidgetEnabled) {
      this._statusBarItem.hide();
      return;
    }
    const providerLabels: Record<RuntimeProviderId, string> = {
      gemini: 'Antigravity',
      claude: 'Claude',
      codex: 'Codex',
      grok: 'Grok',
      kimi: 'Kimi',
      opencode: 'OpenCode',
      pi: 'PI',
      omp: 'OMP',
      dsh: 'DSH',
      zcode: 'ZCode',
      minimax: 'MiniMax',
    };
    const provider = providerLabels[this.getActiveProvider()];
    const model = this.getSelectedModel() ? ` ${this.getSelectedModel()}` : '';
    status ??= this._sessions.get(this._webview)?.status;
    const state = status ? ` ${status}` : '';
    this._statusBarItem.text = `$(comment-discussion) ${provider}${model}${state}`;
    this._statusBarItem.show();
  }

  private _notifyTaskCompletion(id: string): void {
    if (this._suppressTaskCompletionNotification.has(id)) {
      this._forceLog(
        `[STREAM] id=${id} → skip task completion notification (user abort / interactive turn)`,
      );
      return;
    }

    if (this._preview) {
      const request = this._sessions.request(id);
      if (request && !request.failure && request.phase !== 'stopping') notifyChat(request.binding.webview, 'complete');
      return;
    }
    this._maybeShowTaskCompletionNotification(id);
    this._maybePlayTaskCompletionSound();
  }

  /**
   * Opt-in in-panel toast when an AI turn completes.
   * Only the chat webview toast (no VS Code notification / status bar).
   */
  private _maybeShowTaskCompletionNotification(id: string): void {
    try {
      const enabled = this._settingsStore.getTaskCompletionNotificationEnabled();
      if (!enabled) {
        this._forceLog(`[STREAM] id=${id} taskCompletionNotification=off (skipped)`);
        return;
      }
      const preview = (this._latestAssistantPreview.get(id) ?? '').trim();
      const condensed = this._condenseForNotification(preview);
      const title = '任务完成';
      const detail = condensed || 'AI 任务已完成';
      const toastText = `${title}: ${detail.length > 80 ? `${detail.slice(0, 80)}…` : detail}`;

      this._forceLog(`[STREAM] id=${id} taskCompletionNotification → panel toast`);

      const webview = this._resolveWebview(id);
      if (!webview) {
        this._forceLog(`[STREAM] id=${id} taskCompletionNotification skipped: no webview`);
        return;
      }
      callWindowArgs(webview, 'addToast', [toastText, 'success']);
    } catch (error) {
      this._forceLog(`[STREAM] task completion notification failed`);
    }
  }

  /** Collapse multi-line / code-fenced assistant text for a short notification body. */
  private _condenseForNotification(raw: string): string {
    if (!raw) return '';
    const maxInput = 4096;
    const input = raw.length > maxInput ? raw.slice(0, maxInput) : raw;
    const stripped = input
      .replace(/```[a-zA-Z0-9_+\-]*\n/g, '')
      .replace(/```/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const maxLen = 220;
    if (stripped.length <= maxLen) return stripped;
    return `${stripped.slice(0, maxLen - 3)}...`;
  }

  private _maybePlayTaskCompletionSound(): void {
    const soundConfig = this.context.globalState.get<{
      enabled?: boolean;
      onlyWhenUnfocused?: boolean;
      selectedSound?: string;
      customSoundPath?: string;
    }>('ccg.soundConfig', {});

    if (!soundConfig?.enabled) {
      return;
    }

    if (soundConfig.onlyWhenUnfocused && vscode.window.state.focused) {
      return;
    }

    playChatSound(JSON.stringify({
      soundId: soundConfig.selectedSound ?? 'default',
      path: soundConfig.customSoundPath ?? '',
    }));
  }

  private _restartBridgeDaemon(): void {
    this._daemons.invalidate(binding => binding
      ? !!binding.followUpId || this._sessions.ids(binding).length > 0
      : this._textRequestResolvers.size > 0);
  }

  private _daemonExited(binding?: ChatBinding) {
    if (!binding) {
      for (const request of this._textRequestResolvers.values()) {
        clearTimeout(request.timeout);
        request.reject(new Error('AI bridge daemon exited before request completed'));
      }
      this._textRequestResolvers.clear();
      return;
    }
    if (this._preview && binding.provider === 'codex') return this._native?.dispose(binding);
    this._cliRuntime?.release(binding);
    this._sideQuestions?.release(binding, true);
    this._stream?.disconnect(binding);
    for (const id of this._sessions.ids(binding)) {
      this._handleDaemonLine({ id, done: true, success: false, error: 'AI bridge stopped. Check Node.js and retry.' });
    }
  }

  private readonly _lastUsage = new Map<string, TurnMeasurement>();
  private _reqId = 0;
  private _streamStarted = new Set<string>();
  private _contentStarted = new Set<string>();
  private _inThinking = new Set<string>();
  /** Buffer of [MESSAGE] events (assistant/user) accumulated during each streaming turn.
   *  Flushed to the webview as 'turn_messages' just before stream_end, so the frontend
   *  can patch tool_use / tool_result blocks that may have been missed during streaming. */
  private _turnMessageBuffer = new Map<string, any[]>();

  /**
   * Always write to the CC GUI Output channel, even when enableDebugLog is off.
   * Used for user-facing failures so diagnostics are never silently dropped.
   */
  private _forceLog(line: string): void {
    try {
      this._logAppendLine(line);
    } catch {
      // ignore output channel failures
    }
  }

  private _postSendError(webview: vscode.Webview, payload: string, requestId?: string, fromStderr = false): void {
    const raw = typeof payload === 'string' ? payload : String(payload ?? 'Unknown error');
    // User Stop must not surface as a chat ERROR (Codex historically threw "Aborted").
    if (
      requestId
      && this._suppressTaskCompletionNotification.has(requestId)
      && /Aborted|User interrupted|operation was aborted/i.test(raw)
    ) {
      this._forceLog(`[CCG_ERROR] id=${requestId} suppress user-abort send_error`);
      return;
    }
    const request = requestId ? this._sessions.request(requestId) : undefined;
    const content = sendErrorText(raw, fromStderr);
    if (request && requestId) {
      if (!request.chat || request.failure === content) return;
      request.failure = content;
      this._suppressTaskCompletionNotification.add(requestId);
    }
    this._forceLog(`[CCG_ERROR]${requestId ? ` id=${requestId}` : ''} send failed`);
    // When debug is on, also go through the gated logger for continuity in the stream.
    this._log.appendLine(`[CCG_ERROR] send_error posted${requestId ? ` id=${requestId}` : ''} len=${content.length}`);

    if (!this._preview) webview.postMessage({ type: 'send_error', content });
    else if (!request) callWindowArgs(webview, 'addErrorMessage', [content]);
  }

  private _emitStreamStart(id: string, webview: vscode.Webview) {
    if (!this._streamStarted.has(id)) {
      this._streamStarted.add(id);
      this._requestStatus(id, 'Running');
      this._log.appendLine(`[STREAM] id=${id} → stream_start posted to webview`);
      webview.postMessage({ type: 'stream_start' });
    }
  }

  private _emitStreamEnd(id: string, webview: vscode.Webview) {
    // The terminal daemon envelope owns stream_end, including empty and stopped turns.
    if (!this._streamStarted.has(id) && !this._turnMessageBuffer.has(id) && !this._sessions.request(id)) {
      return;
    }

    // Flush turn message buffer BEFORE sending stream_end so the webview can
    // patch tool_use / tool_result blocks before it finalises the assistant message.
    const turnMessages = this._turnMessageBuffer.get(id);
    const request = this._sessions.request(id);
    if (turnMessages && turnMessages.length > 0) {
      const usage = this._lastUsage.get(id);
      if (usage && turnMessages.some((message) => message?.type === 'assistant')) {
        const patchedMessages = [...turnMessages];
        for (let i = patchedMessages.length - 1; i >= 0; i--) {
          const message = patchedMessages[i];
          if (message?.type !== 'assistant') continue;
          patchedMessages[i] = {
            ...message,
            turnUsage: {
              input_tokens: usage.inputTokens ?? 0,
              output_tokens: usage.outputTokens ?? 0,
              cache_creation_input_tokens: usage.cacheWrite ?? 0,
              cache_read_input_tokens: usage.cacheRead ?? 0,
            },
          };
          break;
        }
        this._turnMessageBuffer.set(id, patchedMessages);
      }
      this._log.appendLine(`[STREAM] id=${id} → turn_messages flushing ${turnMessages.length} msgs`);
      webview.postMessage({ type: 'turn_messages', content: JSON.stringify(this._turnMessageBuffer.get(id) ?? turnMessages) });
    }
    this._turnMessageBuffer.delete(id);

    this._streamStarted.delete(id);
    this._contentStarted.delete(id);
    this._inThinking.delete(id);
    this._requestStatus(id, 'Idle');
    if (request?.chat) {
      if (this._preview) {
        const preview = this._claudeStream.finish(request.binding, id, request.failure);
        if (preview) this._latestAssistantPreview.set(id, preview);
      } else {
        webview.postMessage({ type: 'stream_end' });
      }
      this._notifyTaskCompletion(id);
    }
    this._lastUsage.delete(id);
    this._latestAssistantPreview.delete(id);
    this._suppressTaskCompletionNotification.delete(id);
  }

  /** Drop request-scoped maps after the turn is fully finished (done envelope). */
  private _finishRequest(id: string): void {
    this._cliRuntime?.finish(id);
    const request = this._sessions.request(id);
    if (request?.chat) {
      this._stream?.abandon(request.binding, id);
      request.binding.page.endTurn();
    }
    this._permissionIpc.releaseRequest(id);
    this._sessions.finish(id);
    if (request && !this._sessions.ids(request.binding).length) this._daemons.idle(request.binding);
    this._reqIdToUserInputAsTyped.delete(id);
    this._streamStarted.delete(id);
    this._contentStarted.delete(id);
    this._inThinking.delete(id);
    this._turnMessageBuffer.delete(id);
    this._lastUsage.delete(id);
    this._latestAssistantPreview.delete(id);
    this._suppressTaskCompletionNotification.delete(id);
  }

  private _requestStatus(id: string, status: string) {
    const binding = this._sessions.request(id)?.binding;
    if (!binding) return;
    binding.status = status;
    if (binding.webview === this._webview) this._updateStatusBarItem(status);
  }

  private _resolveWebview(id: string) {
    return this._sessions.request(id)?.binding.page.view;
  }

  /**
   * Persist the input-box text (before skill expansion) in order, keyed by session/thread id.
   * Used so "Load from history" shows what the user typed, not the expanded SKILL body.
   */
  private _flushUserInputDisplayForRequest(reqId: string, sessionId: string): void {
    if (!sessionId) return;
    if (this._preview) return;
    const text = this._reqIdToUserInputAsTyped.get(reqId);
    if (text == null) return;
    this._reqIdToUserInputAsTyped.delete(reqId);
    const binding = this._sessions.request(reqId)?.binding;
    if (!binding) return;
    const storageKey = inputKey(binding.workspace, binding.provider, sessionId);
    const all = this.context.globalState.get<Record<string, string[]>>(CCG_USER_INPUT_BY_SESSION_KEY) ?? {};
    const list = all[storageKey] ? [...all[storageKey]] : [];
    list.push(text);
    all[storageKey] = list;
    void this.context.globalState.update(CCG_USER_INPUT_BY_SESSION_KEY, all);
  }

  private _sendToBridge(event: string, content: string, webview: vscode.Webview, message?: BridgeMessage) {
    let binding = this._sessions.get(webview);
    if (!binding) return false;
    if (this._preview && (event === 'steerCapabilitiesRequest' || event === 'steer_message')) {
      return this._claudeStream.control(binding, event, content, message?.turnId);
    }
    const command = chatRequest(event, content, binding);
    if (!command) return false;
    const { method, params, provider } = command;
    const usage = event === 'get_context_usage' && contextDialogId(params.requestId) ? params.requestId : undefined;
    if (event === 'get_context_usage' && !usage) return false;
    if (this._preview && (provider !== binding.provider || provider === 'codex')) return false;
    if (event === 'abort') return this._interrupt(binding, message?.turnId, 'send_cancelled');
    if (event === 'heartbeat') {
      this._daemons.write(binding, { id: String(++this._reqId), method, params }, false);
      return true;
    }
    const cli = this._preview && isCliOnlyProvider(provider);
    if (cli && (!isSend(event) || !this._cliSession.prepare(binding, params))) return false;
    if (this._preview && !cli && (!bindClaudeConfig(binding, this._settingsStore.getClaudeCliPath()) ||
      !prepareClaudeRuntime(binding, params,
      vscode.workspace.isTrusted, this._settingsStore.getStreamingEnabled(), this._settingsStore.getClaudeCliPath()))) {
      message?.reply?.(false, 'claude_runtime_unavailable');
      return false;
    }
    if (provider !== binding.provider) {
      if (message?.confirmed || !isSend(event) || binding.sessionId) return false;
      binding = this._switch(binding, provider);
    }
    if (this._preview && isSend(event) && this._claudeStream.hasPrompt(binding, params.clientMessageId)) return false;
    if (isSend(event) && (binding.cancelTransition || this._sessions.hasWriter(binding))) return false;
    if (this._preview && provider === 'claude') {
      const running = binding.followUpId || this._sessions.ids(binding,true).length;
      try { Object.assign(params, running && !isSend(event) ? binding.activeSupplier : supplierForTurn(binding)); }
      catch {
        callWindowArgs(webview,'addToast',['Supplier unavailable. Select a configured supplier and retry.', 'error']);
        return false;
      }
    }
    if (event === 'reset_runtime' && this._sessions.ids(binding, true).length) this._interrupt(binding);
    const id = String(++this._reqId);
    params.runtimeSessionEpoch = binding.panelId + '-' + binding.generation;
    if (isSend(event)) {
      if (!this._prepareSend(id, binding, params)) {
        message?.reply?.(false, 'claude_skill_changed');
        this._refreshSlashCommands(webview, false);
        return false;
      }
      if (this._preview) params.executionScope = this._permissionIpc.bindExecution(id, binding);
    }
    const confirm = isSend(event) && message?.confirmed === true;
    const request = this._sessions.track(id, event, binding, params, confirm);
    if (request.chat) this.contextMeter.begin(binding);
    if (this._preview && request.chat) {
      this._claudeStream.prepare(binding, id, { ...params, text: this._reqIdToUserInputAsTyped.get(id) ?? params.text });
      if (!confirm) this._claudeStream.accept(binding, id);
    }
    const acceptance = confirm && new Promise<boolean>(resolve => {
      request.resolve = (accepted, code) => {
        message?.reply?.(accepted, accepted ? 'accepted' : code ?? 'not_accepted');
        resolve(accepted);
      };
      request.timer = setTimeout(() => this._interrupt(request.binding, id), 20000);
    });
    const transport = cli ? this._cli : this._daemons;
    if (!transport.write(binding, { id, method, params, confirm })) {
      this._finishRequest(id);
      if (!confirm && request.chat) this._postSendError(webview, 'AI bridge unavailable. Check Node.js and retry.');
      return false;
    }
    if (usage) {
      request.contextUsage = new ContextUsage(webview, usage, this.contextMeter.query(request));
      request.timer = setTimeout(() => {
        this._daemons.expireRead(request.binding, id);
        this._handleDaemonLine({ id, done: true, success: false });
      }, 60000);
    }
    return acceptance || true;
  }

  private _prepareSend(id: string, binding: ChatBinding, params: Record<string, unknown>): boolean {
    this._runtimeContext.enrichSendParams(params, {
      includeEditorContext: this._settingsStore.getAutoOpenFileEnabled(),
    });
    if (binding.provider === 'codex') params.sandboxMode = this._settingsStore.getCodexSandboxMode();
    params.permissionMode ??= binding.mode;
    if (typeof params.text !== 'string' || !params.text) return true;
    const typed = params.text;
    if (typed.startsWith('/')) {
      const expanded = this._slashCommands.expandSkillCommand(typed, binding.provider, this._preview ? binding : undefined);
      if (expanded === false) return false;
      if (expanded !== null) params.text = params.message = expanded;
    }
    this._reqIdToUserInputAsTyped.set(id, typed);
    return true;
  }

  private _interrupt(binding: ChatBinding, target?: string, code?: 'send_cancelled'): boolean | Promise<boolean> {
    const ids = this._sessions.ids(binding, true);
    if (this._preview && !ids.length) return this._claudeStream.stopFollowUp(binding, target);
    if (ids.length !== 1 || (target && target !== ids[0])) return false;
    const request = this._sessions.request(ids[0]);
    if (!request || request.phase === 'stopping') return false;
    clearTimeout(request.timer);
    request.resolve?.(false, code);
    request.resolve = undefined;
    request.phase = 'stopping';
    this._permissionIpc.releaseRequest(ids[0]);
    binding.titleRequest = undefined;
    this._suppressTaskCompletionNotification.add(ids[0]);
    request.timer = setTimeout(() => {
      this._daemons.release(binding);
      this._daemonExited(binding);
    }, this._preview ? 10000 : 5000);
    request.timer.unref();
    const id = String(++this._reqId);
    if (this._preview && isCliOnlyProvider(binding.provider)) return this._cli.abort(binding, ids[0]);
    if (this._preview) {
      return this._daemons.control(binding, {
        id, method: 'claude.abortTurn', params: { sessionId: binding.sessionId, runtimeSessionEpoch: binding.panelId + '-' + binding.generation },
      });
    }
    const sent = this._daemons.write(binding, { id, method: 'abort', params: { targetRequestIds: ids } }, false);
    if (!sent) this._daemonExited(binding);
    return sent;
  }

  /**
   * Push permission mode to the live runtime so mid-turn tool calls honor it.
   * Codex rebuilds thread options per turn, so only Claude and Grok (persistent
   * ACP runtime) and ZCode (persistent app-server) are hot-swapped.
   */
  private _pushPermissionModeLive(mode: string, binding: ChatBinding): void {
    binding.mode = mode;
    // In the preview the plan hook applies its own approved mode. Ordinary
    // changes are frozen for the next turn, never sent twice to the SDK.
    if (this._preview) return;
    const provider = binding.provider;
    if (provider !== 'claude' && provider !== 'grok' && provider !== 'zcode') {
      return;
    }
    const sessionId = binding.sessionId;
    const runtimeSessionEpoch = binding.panelId + '-' + binding.generation;
    const id = String(++this._reqId);
    const params: Record<string, unknown> = { permissionMode: mode };
    if (sessionId) params.sessionId = sessionId;
    if (runtimeSessionEpoch) params.runtimeSessionEpoch = runtimeSessionEpoch;
    this._daemons.write(binding, { id, method: provider + '.setPermissionMode', params }, false);
  }

  private _sendDaemonRequest(event: string, method: string, params: Record<string, unknown>, webview: vscode.Webview): void {
    const binding = this._sessions.get(webview);
    if (!binding) return;
    const id = String(++this._reqId);
    if (this._preview) {
      callWindowArgs(webview, 'showError', ['This command is unavailable in the Claude preview.']);
      return;
    }
    this._sessions.track(id, event, binding, params);
    const normalized = { ...params, workspacePath: binding.cwd, cwd: binding.cwd };
    if (!this._daemons.write(binding, { id, method, params: normalized })) {
      this._finishRequest(id);
      callWindowArgs(webview, 'showError', ['AI bridge unavailable. Check Node.js and retry.']);
    }
  }

  private _startBridge(binding?: ChatBinding) {
    const effectiveWorkingDirectory = this._preview
      ? binding && trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted)
      : binding?.cwd ?? this.getEffectiveWorkingDirectory();
    if (this._preview && (!effectiveWorkingDirectory || !binding)) return;
    if (!fs.existsSync(this._bridgePath)) {
      this._log.appendLine(`[BRIDGE] daemon unavailable`);
      return;
    }
    const nodePath = NodeDetector.find(this.context);
    if (!nodePath) {
      const msg = formatNodeRequirementError(undefined, null);
      this._forceLog('[BRIDGE] unsupported_node_version');
      // Log only — do not toast on every start attempt (frontend polls often).
      return;
    }
    const nodeVersion = readNodeVersion(nodePath);
    if (!isNodeVersionSupported(nodeVersion)) {
      this._forceLog('[BRIDGE] unsupported_node_version');
      // Log only. Settings Environment tab shows a persistent banner; chat
      // is notified (debounced) when the user actually sends a message.
      return;
    }
    this._log.appendLine(
      `[BRIDGE] Starting daemon`,
    );

    // Remove proxy environment variables to prevent 502 Bad Gateway errors
    // Node.js HTTP client auto-reads these vars, but the proxy may not handle all requests correctly
    const bridgeEnv: NodeJS.ProcessEnv = {
      ...process.env, ...this._permissionIpc.daemonEnvironment(this._preview ? binding : undefined),
    };
    if (this._preview && binding && isCliOnlyProvider(binding.provider)) {
      const env = this._cliSession.environment(binding);
      if (!env) return;
      Object.assign(bridgeEnv, env);
    } else if (this._preview && binding?.provider === 'codex') {
      bridgeEnv.__AI_BRIDGE_ENV_PROBED = '1';
    } else if (this._preview) {
      const config = binding && boundClaudeConfig(binding);
      if (!config) return;
      const { directory, cli: cliPath } = config;
      if (directory) bridgeEnv.CLAUDE_CONFIG_DIR = directory;
      else delete bridgeEnv.CLAUDE_CONFIG_DIR;
      if (cliPath) bridgeEnv.CLAUDE_CODE_PATH = cliPath;
      // The extension already resolves PATH. A second login shell could
      // unexpectedly load credentials or switch CLI versions after preflight.
      bridgeEnv.__AI_BRIDGE_ENV_PROBED = '1';
    }
    // Sparse-PATH hardening (upstream 94c3292b EnvironmentConfigurator, mirrors
    // ai-bridge/utils/cli-path.js commonCliBinDirs): the daemon's children —
    // MCP servers, `#!/usr/bin/env node` CLI shims — inherit this env, so give
    // it the detected node install dir plus the user's common CLI bin dirs.
    const pathKey = process.platform === 'win32' ? 'Path' : 'PATH';
    const pathSep = process.platform === 'win32' ? ';' : ':';
    const existingPath = String(bridgeEnv[pathKey] || bridgeEnv.PATH || '')
      .split(pathSep)
      .filter(Boolean);
    const seenPathDirs = new Set<string>();
    const mergedPathParts: string[] = [];
    for (const dir of [path.dirname(nodePath), ...existingPath, ...commonCliBinDirs()]) {
      if (!dir || seenPathDirs.has(dir)) continue;
      seenPathDirs.add(dir);
      mergedPathParts.push(dir);
    }
    bridgeEnv[pathKey] = mergedPathParts.join(pathSep);
    if (pathKey !== 'PATH') {
      bridgeEnv.PATH = bridgeEnv[pathKey];
    }
    const proxyVars = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'];
    const removedProxyVars: string[] = [];
    for (const key of proxyVars) {
      if (bridgeEnv[key]) {
        removedProxyVars.push(key);
        delete bridgeEnv[key];
      }
    }
    if (removedProxyVars.length > 0) {
      this._log.appendLine(`[BRIDGE] Removed proxy env vars for daemon: ${removedProxyVars.join(', ')}`);
    }
    bridgeEnv.WORKSPACE_PATH = binding?.workspace ?? this._workspacePath;
    if (effectiveWorkingDirectory) {
      bridgeEnv.PROJECT_PATH = effectiveWorkingDirectory;
      bridgeEnv.IDEA_PROJECT_PATH = effectiveWorkingDirectory;
    }

    return cp.spawn(nodePath, [this._bridgePath], {
      cwd: effectiveWorkingDirectory || os.homedir(),
      env: bridgeEnv,
    });

  }

  private _recordMeasurement(id: string, measurement: TurnMeasurement | undefined, source: MeterSource) {
    const request = this._sessions.request(id);
    if (!request?.chat || !measurement) return;
    const { provider, workspace, panelId } = request.binding;
    const model = request.model || 'unknown';
    this._lastUsage.set(id, measurement);
    this._usageStatistics.recordUsage({
      provider, workspace, turnId: panelId + id, sessionId: request.sessionId, model, ...measurement,
    });
    this.contextMeter.observe(request, measurement, source);
  }

  private _handleDaemonLine(msg: DaemonPacket) {
    // Daemon lifecycle / side-channel events (no request id)
    if (msg.type === 'daemon') {
      if (msg.event === 'ready') {
        for (const binding of this._sessions.pages) binding.page.runtimeReady();
      } else if (msg.event === 'sdk_ready') {
        // Background SDK preload finished (ready fires before it since fa2010cc).
        this._log.appendLine('[BRIDGE] daemon background SDK preload complete (sdk_ready)');
      } else if (msg.event === 'title_generated') {
        const sessionId = typeof msg.sessionId === 'string' ? msg.sessionId.trim() : '';
        const title = typeof msg.title === 'string' ? msg.title.trim() : '';
        const owner = this._sessions.titleOwner(msg.id, sessionId, title);
        if (owner) {
          callWindowArgs(owner, 'updateSessionTitle', [sessionId, title]);
        }
      }
      return;
    }

    // heartbeat response — ignore after clearing request bookkeeping.
    if (msg.type === 'heartbeat') {
      if (msg.id) this._finishRequest(msg.id);
      return;
    }

    if (msg.id && this._handleInternalTextRequestLine(msg)) {
      return;
    }

    const request = this._sessions.request(msg.id);
    if (!request) return;
    const { provider, page } = request.binding;
    const webview = page.view;
    if (msg.type === 'accepted') {
      if (request.phase !== 'pending') return;
      clearTimeout(request.timer);
      request.phase = 'running';
      request.resolve?.(true);
      if (this._preview && request.chat) {
        this._requestStatus(msg.id, 'Running');
        this._claudeStream.accept(request.binding, msg.id);
      }
      request.resolve = undefined;
      return;
    }
    if (request.phase === 'pending') {
      if (msg.done) this._finishRequest(msg.id);
      return;
    }
    if (request.phase === 'stopping' && !msg.done) return;
    if (request.phase === 'ending' && !msg.done && !msg.stderr
      && !msg.line?.startsWith('[SEND_ERROR]') && !msg.line?.startsWith('[USAGE]')) return;

    // Tagged stderr (e.g. [SEND_ERROR]) must still reach the UI. Daemon routes
    // console.error to msg.stderr; without this branch config/auth failures are
    // only visible in the log panel and the chat appears to "flash then stop".
    if (msg.stderr !== undefined) {
      const stderrLine = String(msg.stderr);
      // Always log stderr that looks like a failure (not gated by enableDebugLog).
      if (
        stderrLine.includes('[SEND_ERROR]')
        || stderrLine.includes('Error loading config')
        || stderrLine.includes('ERROR')
        || /error/i.test(stderrLine)
      ) {
        this._forceLog(`[BRIDGE] AI stderr id=${msg.id} len=${stderrLine.length}`);
      } else {
        this._log.appendLine(`[BRIDGE] Internal AI stderr id=${msg.id} len=${stderrLine.length}`);
      }
      const sendErrorIdx = stderrLine.indexOf('[SEND_ERROR] ');
      if (sendErrorIdx >= 0) {
        const payload = stderrLine.slice(sendErrorIdx + '[SEND_ERROR] '.length).trim();
        if (payload) {
          this._postSendError(webview, payload, msg.id, true);
        }
      }
      // Continue — a request may also emit stdout lines in the same envelope.
      if (msg.line === undefined && !msg.done) {
        return;
      }
    }

    // Streaming line events
    if (msg.line !== undefined) {
      const line: string = msg.line;
      const requestEvent = request.event;

      if (request.contextUsage) return request.contextUsage.read(line);

      if (requestEvent === 'rewind_files' && this._handleRewindLine(line, webview)) {
        return;
      }

      if (this._handleMcpLine(line, requestEvent, webview)) {
        return;
      }

      if (!request.chat) return;
      if (this._preview && this._claudeStream.line(request.binding, msg.id, line)) return;
      if (line === '[STREAM_START]') {
        this._emitStreamStart(msg.id, webview);
      } else if (line === '[STREAM_END]' || line === '[MESSAGE_END]') {
        request.phase = 'ending';
      } else if (line === '[STREAM_HEARTBEAT]') {
        // Keep stall watchdog alive during long tool phases with no text deltas
        // (Codex app-server / multi-step turns). Does not open a new stream.
        callWindowArgs(webview, 'onStreamingHeartbeat', []);
      } else if (line === '[BLOCK_RESET]') {
        // Content-block boundary mid-stream (content_block_start or per-block
        // normalized assistant snapshot). The webview starts a fresh thinking
        // block instead of merging subsequent deltas into the previous one.
        webview.postMessage({ type: 'block_reset' });
      } else if (line.startsWith('[CONTENT_DELTA] ')) {
        let delta: unknown;
        const rawDelta = line.slice('[CONTENT_DELTA] '.length);
        try {
          delta = JSON.parse(rawDelta);
        } catch {
          // Malformed JSON: daemon appends an extra trailing `"` in some versions.
          // Strip the trailing `"` and retry parse (e.g. `"3""` → `"3"` → `3`).
          try {
            delta = JSON.parse(rawDelta.trimEnd().replace(/"$/, ''));
          } catch {
            // Last resort: strip all surrounding quotes
            delta = rawDelta.trim().replace(/^"|"$/g, '');
          }
        }
        if (typeof delta !== 'string') return;
        this._emitStreamStart(msg.id, webview);
        // Mark that assistant text has already been streamed. Otherwise the later
        // [MESSAGE] { type: "result" } handler would treat the turn as having no
        // streamed text and emit `parsed.result` as an extra content_delta (e.g. "2"
        // + "2" → "22" for a short answer like 1+1). See _contentStarted in result branch.
        this._contentStarted.add(msg.id);
        webview.postMessage({ type: 'content_delta', content: delta });
        if (typeof delta === 'string' && delta) {
          const prev = this._latestAssistantPreview.get(msg.id) ?? '';
          this._latestAssistantPreview.set(msg.id, prev + delta);
        }
      } else if (line.startsWith('[CONTENT] ')) {
        const delta = line.slice('[CONTENT] '.length);
        this._inThinking.delete(msg.id); // switch from thinking to content
        this._emitStreamStart(msg.id, webview);
        if (this._contentStarted.has(msg.id)) {
          webview.postMessage({ type: 'content_delta', content: '\n' });
        }
        this._contentStarted.add(msg.id);
        webview.postMessage({ type: 'content_delta', content: delta });
        if (delta) {
          const prev = this._latestAssistantPreview.get(msg.id) ?? '';
          this._latestAssistantPreview.set(msg.id, prev ? `${prev}\n${delta}` : delta);
        }
      } else if (line.startsWith('[THINKING_DELTA] ')) {
        const delta = this._safeJson<unknown>(line.slice('[THINKING_DELTA] '.length), null);
        if (typeof delta !== 'string') return;
        this._emitStreamStart(msg.id, webview);
        webview.postMessage({ type: 'thinking_delta', content: delta });
      } else if (line.startsWith('[THINKING] ')) {
        const text = line.slice('[THINKING] '.length);
        this._emitStreamStart(msg.id, webview);
        this._inThinking.add(msg.id);
        webview.postMessage({ type: 'thinking_delta', content: text });
      } else if (line.startsWith('[THINKING_HINT] ')) {
        const hint = line.slice('[THINKING_HINT] '.length).trim();
        if (hint) {
          callWindowArgs(webview, 'addToast', [hint, 'info']);
        }
      } else if (line.startsWith('[SESSION_ID] ') || line.startsWith('[THREAD_ID] ')) {
        const sessionId = line.slice(line.indexOf(' ') + 1).trim();
        if (!sessionId || (this._preview && !isValidSessionId(sessionId)) || !this._sessions.claim(request, sessionId)) {
          this._postSendError(webview, 'Session conflict. Start a new chat and retry.', msg.id);
          this._interrupt(request.binding, msg.id);
          return;
        }
        this._recordMeasurement(msg.id, this._lastUsage.get(msg.id), false);
        this._flushUserInputDisplayForRequest(msg.id, sessionId);
        if (this._preview) callWindowArgs(webview, 'setSessionId', [sessionId]);
        else webview.postMessage({ type: 'session_id', content: sessionId });
        this._historyFor(webview).recordSessionId(sessionId, webview, provider);
      } else if (line.startsWith('[MODEL] ')) {
        const model = line.slice('[MODEL] '.length).trim();
        if (model) request.model = model;
      } else if (line.startsWith('[MESSAGE] ')) {
        let payload = line.slice('[MESSAGE] '.length);
        // Extract model from assistant messages
        try {
          let parsed = JSON.parse(payload);
          if (request.chat) {
            this._fileUndo.observe({
              webview, requestId: msg.id, provider,
              sessionId: request.sessionId,
            }, parsed);
          }
          parsed = sanitizeUserMessagePayload(parsed);
          // Resolve local_image file paths to base64 so webview CSP can render them
          if (parsed?.message?.content && Array.isArray(parsed.message.content)) {
            const resolved = parsed.message.content.map((block: any) => {
              if (block?.type === 'local_image' && typeof block.path === 'string' && block.path) {
                try {
                  const data = fs.readFileSync(block.path);
                  const ext = path.extname(block.path).slice(1).toLowerCase();
                  const mediaType = ext === 'jpg' ? 'image/jpeg' : `image/${ext || 'png'}`;
                  return { type: 'image', source: { type: 'base64', media_type: mediaType, data: data.toString('base64') } };
                } catch { return block; }
              }
              return block;
            });
            parsed = { ...parsed, message: { ...parsed.message, content: resolved } };
          }
          payload = JSON.stringify(parsed);
          if (
            parsed?.type === 'status' &&
            typeof parsed.message === 'string' &&
            /Reconnecting\.\.\.\s*\d+\/\d+/i.test(parsed.message)
          ) {
            callWindowArgs(webview, 'addErrorMessage', [parsed.message]);
          }
          if ((parsed.type === 'assistant' || parsed.type === 'user') && parsed.message?.content) {
            const sid = request.sessionId;
            const text = this._historyService.extractCodexTextFromContent(parsed.message.content);
            if (parsed.type === 'assistant' && text.trim()) {
              // Codex non-streaming (or final-only CLI snapshots) may only send
              // [MESSAGE] without prior [CONTENT_DELTA]. Surface text once so the
              // webview streaming slot is not left blank.
              if (!this._contentStarted.has(msg.id)) {
                this._emitStreamStart(msg.id, webview);
                this._contentStarted.add(msg.id);
                webview.postMessage({ type: 'content_delta', content: text });
              } else {
                this._contentStarted.add(msg.id);
              }
              this._latestAssistantPreview.set(msg.id, text.trim());
            }
            // Codex history cache is provider-specific. Grok/Claude/etc. also emit
            // [MESSAGE] with session ids — writing them here incorrectly lists those
            // turns under Codex history when the user switches providers.
            if (sid) {
              if (
                provider === 'codex'
                && (text || this._historyService.extractCodexBlocksFromContent(parsed.message.content).length > 0)
              ) {
                this._historyService.appendCodexHistoryMessage(
                  sid,
                  parsed.type === 'assistant' ? 'assistant' : 'user',
                  parsed.message.content,
                  new Date().toISOString(),
                );
              }
            }
          }
          if (parsed.type === 'assistant') {
            if (typeof parsed.message?.model === 'string' && parsed.message.model) request.model = parsed.message.model;
            this._recordMeasurement(msg.id, mergeMeasurement(this._lastUsage.get(msg.id), parsed.message?.usage),
              provider === 'claude' ? 'sample' : false);
          }
          if (parsed.type === 'result') {
            const usage = mergeMeasurement(this._lastUsage.get(msg.id), parsed.usage, parsed.total_cost_usd);
            this._recordMeasurement(msg.id, usage, 'result');
            if (parsed.result && typeof parsed.result === 'string') {
              if (parsed.result.trim()) {
                this._latestAssistantPreview.set(msg.id, parsed.result.trim());
              }
              // Fallback only: if no assistant text streamed this turn, emit final result once.
              if (!this._contentStarted.has(msg.id)) {
                this._emitStreamStart(msg.id, webview);
                this._contentStarted.add(msg.id);
                webview.postMessage({ type: 'content_delta', content: parsed.result });
              }
            }
          }
          // Structural assistant/user messages (tool_use / tool_result) must open
          // the stream even when no CONTENT_DELTA has arrived yet — otherwise the
          // webview keeps loading=true while onMessage drops the payload.
          if (parsed.type === 'assistant' || parsed.type === 'user') {
            this._emitStreamStart(msg.id, webview);
            if (!this._turnMessageBuffer.has(msg.id)) this._turnMessageBuffer.set(msg.id, []);
            this._turnMessageBuffer.get(msg.id)!.push(parsed);
            const hasToolUse = Array.isArray(parsed.message?.content) && parsed.message.content.some((b: any) => b?.type === 'tool_use');
            const hasAskUserQuestionToolUse = Array.isArray(parsed.message?.content) && parsed.message.content.some((b: any) =>
              b?.type === 'tool_use' && (b?.name === 'AskUserQuestion' || b?.tool_name === 'AskUserQuestion')
            );
            if (hasAskUserQuestionToolUse) {
              this._suppressTaskCompletionNotification.add(msg.id);
              this._log.appendLine(`[STREAM] id=${msg.id} detected AskUserQuestion tool_use → suppress completion notification`);
            }
            this._log.appendLine(`[STREAM] id=${msg.id} buffered [MESSAGE] type=${parsed.type} toolUse=${hasToolUse}`);
          }
          // Background Agent lifecycle: SDK emits type=system subtype=task_notification
          // after the parent turn's result. Webview StatusPanel listens on
          // window.onTaskEvent — without this fan-out async agents stay "running"
          // forever after the main conversation settles.
          if (parsed.type === 'system' && parsed.subtype === 'task_notification') {
            callWindowFunction(webview, 'onTaskEvent', parsed);
            this._log.appendLine(
              `[STREAM] id=${msg.id} task_notification tool_use_id=${parsed.tool_use_id ?? ''} status=${parsed.status ?? ''}`,
            );
          }
          // Real Anthropic (OAuth subscription) backends emit rate_limit_event
          // during turns; cache rate_limit_info so the get_claude_plan_usage poll
          // can surface utilization + reset in the ContextBar. API-key/proxy
          // backends never emit it, so the bar stays hidden there.
          if (parsed.type === 'rate_limit_event'
            && parsed.rate_limit_info
            && typeof parsed.rate_limit_info === 'object') {
            this._claudePlanUsage.cacheRateLimitInfo(parsed.rate_limit_info);
          }
        } catch { /* ignore */ }
        webview.postMessage({ type: 'message_data', content: payload });
      } else if (line.startsWith('[SEND_ERROR] ') || line.startsWith('[ERROR] ')) {
        const payload = line.replace(/^\[[A-Z_]+\] /, '');
        this._postSendError(webview, payload, msg.id);
      } else if (line.startsWith('[USAGE] ')) {
        const payload = line.slice('[USAGE] '.length);
        const usage = mergeMeasurement(this._lastUsage.get(msg.id), this._safeJson<unknown>(payload, null));
        if (!usage) return;
        webview.postMessage({ type: 'usage_data', content: payload });
        this._recordMeasurement(msg.id, usage, 'sample');
      } else if (!line.startsWith('[')) {
        // Daemon request-result envelopes (no protocol tag) must never become chat text.
        // Codex/Claude print e.g. {"success":true,"threadId":"...","result":"3","transport":"app-server"}
        // at end of turn for demux — showing them as content_delta leaks JSON into the UI.
        // Same for structured daemon events (title_log / title_generated) that may still
        // arrive tagged with a request id if demux missed the pass-through path.
        const trimmedBare = line.trim();
        if (trimmedBare.startsWith('{')) {
          try {
            const parsedBare = JSON.parse(trimmedBare) as {
              type?: unknown;
              event?: unknown;
              success?: unknown;
              error?: unknown;
              threadId?: unknown;
              sessionId?: unknown;
              title?: unknown;
              result?: unknown;
              transport?: unknown;
              details?: unknown;
              level?: unknown;
              message?: unknown;
            };
            if (parsedBare && typeof parsedBare === 'object' && parsedBare.type === 'daemon') {
              if (parsedBare.event === 'title_generated') {
                const sessionId = typeof parsedBare.sessionId === 'string' ? parsedBare.sessionId.trim() : '';
                const title = typeof parsedBare.title === 'string' ? parsedBare.title.trim() : '';
                if (this._sessions.titleOwner(msg.id, sessionId, title)) {
                  callWindowArgs(webview, 'updateSessionTitle', [sessionId, title]);
                }
              } else {
                this._log.appendLine(
                  `[STREAM] id=${msg.id} swallow daemon event event=${String(parsedBare.event ?? '')}`,
                );
              }
              return;
            }
            if (parsedBare && typeof parsedBare === 'object' && 'success' in parsedBare) {
              if (parsedBare.success === false) {
                this._postSendError(webview, trimmedBare, msg.id);
              } else {
                this._log.appendLine(
                  `[STREAM] id=${msg.id} swallow success envelope transport=${String(parsedBare.transport ?? '')}`,
                );
              }
              return;
            }
          } catch {
            // fall through to content routing
          }
        }
        // Bare text line — route to thinking or content based on current state
        this._emitStreamStart(msg.id, webview);
        if (this._inThinking.has(msg.id)) {
          webview.postMessage({ type: 'thinking_delta', content: '\n' + line });
        } else {
          if (this._contentStarted.has(msg.id)) {
            webview.postMessage({ type: 'content_delta', content: '\n' });
          }
          this._contentStarted.add(msg.id);
          webview.postMessage({ type: 'content_delta', content: line });
        }
      }
      return;
    }

    // Request done
    if (msg.done) {
      if (request.phase === 'stopping' || msg.cancelled) {
        this._suppressTaskCompletionNotification.add(msg.id);
        this._reqIdToUserInputAsTyped.delete(msg.id);
      } else if (!msg.success) {
        this._reqIdToUserInputAsTyped.delete(msg.id);
        if (request.event === 'rewind_files') {
          callWindowFunction(webview, 'onRewindResult', { success: false, message: 'Unable to rewind files. Refresh and retry.' });
        } else if (request.chat && !request.failure) {
          this._postSendError(webview, JSON.stringify(msg.error ?? 'Unknown error'), msg.id);
        }
      } else if (request.sessionId) {
        this._flushUserInputDisplayForRequest(msg.id, request.sessionId);
      }
      request.contextUsage?.finish(msg.success === true && !msg.cancelled);
      if (request.chat) this._emitStreamEnd(msg.id, webview);
      this._finishRequest(msg.id);
    }
  }

  private _isMcpRequestEvent(event: string | undefined): boolean {
    return event === 'get_mcp_server_status'
      || event === 'get_codex_mcp_server_status'
      || event === 'get_mcp_server_tools'
      || event === 'get_codex_mcp_server_tools'
      // Codex list/write ops stream the native server list tagged [MCP_SERVER_LIST].
      || event === 'get_codex_mcp_servers'
      || event === 'add_codex_mcp_server'
      || event === 'update_codex_mcp_server'
      || event === 'delete_codex_mcp_server'
      || event === 'toggle_codex_mcp_server';
  }

  private _handleInternalTextRequestLine(msg: DaemonPacket): boolean {
    const request = this._textRequestResolvers.get(msg.id);
    if (!request) {
      return false;
    }

    if (msg.stderr) {
      this._log.appendLine(`[BRIDGE] Internal AI stderr id=${msg.id} len=${String(msg.stderr).length}`);
      return true;
    }

    if (msg.line !== undefined) {
      const line = String(msg.line);
      if (line.startsWith('[CONTENT_DELTA] ')) {
        const rawDelta = line.slice('[CONTENT_DELTA] '.length);
        try {
          const parsed = JSON.parse(rawDelta);
          request.chunks.push(typeof parsed === 'string' ? parsed : String(parsed ?? ''));
        } catch {
          // Keep whitespace; only strip wrapping JSON quotes when present.
          const unquoted = rawDelta.replace(/^"/, '').replace(/"$/, '');
          request.chunks.push(unquoted);
        }
        this._emitInternalTextProgress(request);
        return true;
      }
      if (line.startsWith('[CONTENT] ')) {
        request.chunks.push(line.slice('[CONTENT] '.length));
        this._emitInternalTextProgress(request);
        return true;
      }
      if (line.startsWith('[MESSAGE] ')) {
        const parsed = this._safeJson<any>(line.slice('[MESSAGE] '.length), null);
        const text = this._extractTextFromDaemonMessage(parsed);
        if (text) {
          request.chunks.push(text);
          this._emitInternalTextProgress(request);
        }
        return true;
      }
      const parsed = this._safeJson<any>(line, null);
      if (parsed?.result && typeof parsed.result === 'string') {
        request.chunks.push(parsed.result);
        this._emitInternalTextProgress(request);
      }
      return true;
    }

    if (msg.done) {
      this._textRequestResolvers.delete(msg.id);
      if (!this._textRequestResolvers.size) this._daemons.idle(undefined);
      clearTimeout(request.timeout);
      if (!msg.success) {
        request.reject(new Error(msg.error ?? 'Internal AI text request failed'));
        return true;
      }
      request.resolve(dedupeTextChunks(request.chunks));
      return true;
    }

    return true;
  }

  private _emitInternalTextProgress(request: {
    chunks: string[];
    onProgress?: (partial: string) => void;
  }): void {
    if (!request.onProgress) return;
    const partial = dedupeTextChunks(request.chunks);
    if (partial) {
      try {
        request.onProgress(partial);
      } catch {
        // ignore consumer errors
      }
    }
  }

  private _extractTextFromDaemonMessage(parsed: any): string {
    if (!parsed) {
      return '';
    }
    if (parsed.type === 'result' && typeof parsed.result === 'string') {
      return parsed.result;
    }
    if (parsed.type === 'assistant' && parsed.message?.content) {
      return this._historyService.extractCodexTextFromContent(parsed.message.content);
    }
    if (parsed.type === 'assistant' && typeof parsed.text === 'string') {
      return parsed.text;
    }
    return '';
  }

  private _handleMcpLine(line: string, requestEvent: string | undefined, webview: vscode.Webview): boolean {
    if (!this._isMcpRequestEvent(requestEvent)) {
      return false;
    }

    if (line.startsWith('[MCP_SERVER_STATUS]')) {
      const payload = this._safeJson<any[]>(this._tagPayload(line, '[MCP_SERVER_STATUS]'), []);
      webview.postMessage({
        type: requestEvent === 'get_codex_mcp_server_status' ? 'update_codex_mcp_server_status' : 'update_mcp_server_status',
        content: JSON.stringify(payload),
      });
      return true;
    }

    // Codex native server list (from the `codex mcp` CLI). A plain list request
    // refreshes the panel; a status request maps the list to status entries.
    if (line.startsWith('[MCP_SERVER_LIST]')) {
      const servers = this._safeJson<any[]>(this._tagPayload(line, '[MCP_SERVER_LIST]'), []);
      if (requestEvent === 'get_codex_mcp_server_status') {
        const statusList = servers.map((s) => ({
          name: s.name || s.id,
          status: s.enabled === false ? 'failed' : 'pending',
          error: s.enabled === false ? 'Disabled' : undefined,
        }));
        webview.postMessage({ type: 'update_codex_mcp_server_status', content: JSON.stringify(statusList) });
      } else {
        webview.postMessage({ type: 'update_codex_mcp_servers', content: JSON.stringify(servers) });
      }
      return true;
    }

    // Codex mutation receipts (from the `codex mcp` CLI ops). Success fires the
    // matching webview callback only after config.toml was written; failures
    // surface a clear error instead of a false-positive toast.
    if (line.startsWith('[MCP_SERVER_MUTATED]')) {
      const payload = this._safeJson<any>(this._tagPayload(line, '[MCP_SERVER_MUTATED]'), null);
      if (payload) {
        if (payload.ok) {
          const callbackByOp: Record<string, string> = {
            add: 'codexMcpServerAdded',
            update: 'codexMcpServerUpdated',
            rename: 'codexMcpServerUpdated',
            remove: 'codexMcpServerDeleted',
            toggle: 'codexMcpServerToggled',
          };
          const fn = callbackByOp[String(payload.op)];
          if (fn === 'codexMcpServerDeleted') {
            callWindowArgs(webview, fn, [payload.name ?? payload.id ?? '']);
          } else if (fn) {
            callWindowFunction(webview, fn, payload);
          }
        } else {
          callWindowArgs(webview, 'showError', [payload.error ?? 'Codex MCP operation failed']);
        }
      }
      return true;
    }

    if (line.startsWith('[MCP_SERVER_TOOLS]')) {
      const payload = this._safeJson<any>(this._tagPayload(line, '[MCP_SERVER_TOOLS]'), null);
      if (payload) {
        callWindowFunction(webview, 'updateMcpServerTools', payload);
      }
      return true;
    }

    const barePayload = this._safeJson<any>(line.trim(), null);
    if (barePayload && typeof barePayload === 'object') {
      if (requestEvent === 'get_mcp_server_tools' || requestEvent === 'get_codex_mcp_server_tools') {
        callWindowFunction(webview, 'updateMcpServerTools', barePayload);
      }
      return true;
    }

    return false;
  }

  private _tagPayload(line: string, tag: string): string {
    return line.slice(tag.length).trim();
  }

  private _handleRewindLine(line: string, webview: vscode.Webview): boolean {
    const payload = this._tryParseJsonLine(line);
    if (!payload) return true;
    const success = payload.success === true;
    callWindowFunction(webview, 'onRewindResult', {
      success,
      filesRestored: payload.filesRestored,
      message: success ? undefined : `Failed to restore files: ${payload.error ?? 'Unknown error'}`,
    });
    return true;
  }

  private _tryParseJsonLine(line: string): any | null {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) return null;
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }

  private _getUsageStatistics(_content: string, webview: vscode.Webview) {
    this._usageStatistics.postStatistics(webview);
  }

  /**
   * Gate Output Channel writes via `ccGui.enableDebugLog` (default: false).
   * When disabled, the gated facade's append* is a no-op so normal use stays quiet.
   */
  private _applyDebugLogSetting(fromConfigChange: boolean): void {
    const enabled =
      vscode.workspace.getConfiguration('ccGui').get<boolean>('enableDebugLog') === true;
    this._debugLogEnabled = enabled;
    // Drive view/title menu visibility for openDevTools (package.json when clause).
    void vscode.commands.executeCommand('setContext', 'ccGui.enableDebugLog', enabled);
    if (enabled) {
      // Always stamp a marker when the gate opens — including cold start with a
      // persisted ON setting — so users do not need to toggle the switch to verify.
      // Use force writer (not the gated facade) so the marker is never dropped.
      this._logAppendLine(`[CC GUI] Debug log enabled (ccGui.enableDebugLog) at ${new Date().toISOString()}`);
      // Select this channel in the Output panel. Without show(), dispose+recreate
      // can leave the panel stuck on a disposed/empty view even though logs write.
      try {
        this._rawLog.show(true);
      } catch {
        // ignore UI failures
      }
    } else if (fromConfigChange) {
      this._logAppendLine('[CC GUI] Debug log disabled (ccGui.enableDebugLog)');
    }
  }

  dispose() {
    this._configListener?.dispose();
    this._runtimeContext.dispose();
    for (const binding of this._sessions.pages) this.unregisterWebview(binding.webview);
    this._daemons.dispose();
    this._permissionIpc.dispose();
    // Output channel is also on context.subscriptions; avoid double-dispose races.
  }

  // ── globalState helpers ───────────────────────────────────────────────────
  private _state(key: string, defaultVal: string): string {
    return (this.context.globalState.get<string>(`ccg.${key}`) ?? defaultVal);
  }
  private _setState(key: string, value: string) {
    this.context.globalState.update(`ccg.${key}`, value);
  }
}
