import { loadHost } from './load-host.mjs';

export function bridgeFixture(cwd, window = {}, workspace = {}) {
  const vscode = { window, workspace };
  const { ChatSessions, BridgeServer, HistoryService, SlashCommandService } =
    loadHost('scripts/test/bridge-modules.ts', vscode);
  const { SettingsStore } = loadHost('src/bridge/services/SettingsStore.ts', vscode);
  const messages = [], writes = [], logs = [];
  const webview = { postMessage: message => messages.push(message) };
  const log = { appendLine: line => logs.push(line) };
  const state = new Map();
  const globalState = { get: (key, fallback) => state.get(key) ?? fallback,
    update: async (key, value) => state.set(key, value) };
  // Bypass constructor side effects (watchers, status bar and actual daemon).
  const bridge = Object.assign(Object.create(BridgeServer.prototype), {
    context: { globalState }, _sessions: new ChatSessions(), _callbacks: [],
    _inThinking: new Set(), _suppressTaskCompletionNotification: new Set(),
    _workspacePath: cwd, _reqId: 0, _log: log, _logAppendLine: log.appendLine,
    _daemons: {
      release() {}, idle() {}, expireRead() {}, pids: () => new Set(),
      async control(owner, packet) { return this.write(owner, packet); },
      write(owner, packet) {
        writes.push(structuredClone(packet));
        if (packet.confirm) bridge._handleDaemonLine({ id: packet.id, type: 'accepted' });
        return true;
      },
    },
    _permissionIpc: { bindExecution: () => 'synthetic-scope', start() {}, replayPendingDialogs() {}, releaseRequest() {}, releaseWebview() {} },
    _fileUndo: { observe() {} },
    _runtimeContext: { enrichSendParams() {} }, _settingsStore: new SettingsStore({ globalState }),
    _historyService: new HistoryService({ globalState }, log, () => {}, () => cwd),
    _usageStatistics: { recordUsage() {}, postUsageUpdate() {} }, _updateStatusBarItem() {},
    _textRequestResolvers: new Map(),
    _reqIdToUserInputAsTyped: new Map(), _lastUsage: new Map(), _latestAssistantPreview: new Map(),
    _turnMessageBuffer: new Map(), _contentStarted: new Set(), _streamStarted: new Set(),
  });
  bridge.registerWebview(webview);
  bridge._webview = webview;
  bridge._slashCommands = new SlashCommandService(() => cwd, () => bridge.getActiveProvider(), log);
  return { bridge, webview, messages, writes, state, logs };
}

export function mockVscode(cwd) {
  const subscribe = () => ({ dispose() {} });
  return {
    version: '1.106.0',
    ConfigurationTarget: { Workspace: 2 },
    workspace: {
      workspaceFolders: [{ uri: { scheme: 'file', fsPath: cwd } }], textDocuments: [],
      getConfiguration: () => ({ get() {} }), onDidChangeConfiguration: subscribe,
      registerTextDocumentContentProvider: subscribe, onDidCloseTextDocument: subscribe,
      onDidChangeWorkspaceFolders: subscribe,
    },
    tasks: { taskExecutions: [], onDidStartTask: subscribe, onDidEndTask: subscribe },
    debug: { onDidStartDebugSession: subscribe, onDidTerminateDebugSession: subscribe },
    commands: { executeCommand() {} }, StatusBarAlignment: { Left: 1 },
    window: {
      terminals: [], createOutputChannel: () => ({ append() {}, appendLine() {}, dispose() {} }),
      createStatusBarItem: () => ({ show() {}, hide() {} }), onDidOpenTerminal: subscribe,
      onDidCloseTerminal: subscribe, onDidStartTerminalShellExecution: subscribe,
      onDidEndTerminalShellExecution: subscribe, onDidChangeTextEditorSelection: subscribe,
      onDidChangeActiveTextEditor: subscribe,
    },
  };
}
