import { loadHost } from './load-host.mjs';

export function bridgeFixture(cwd, window = {}) {
  const vscode = { window };
  const { BridgeServer } = loadHost('src/bridge.ts', vscode);
  const { HistoryService } = loadHost('src/bridge/services/HistoryService.ts', vscode);
  const { SlashCommandService } = loadHost('src/bridge/services/SlashCommandService.ts', vscode);
  const messages = [], writes = [], logs = [];
  const webview = { postMessage: message => messages.push(message) };
  const log = { appendLine: line => logs.push(line) };
  const state = new Map();
  const globalState = { get: (key, fallback) => state.get(key) ?? fallback,
    update: async (key, value) => state.set(key, value) };
  // Bypass constructor side effects (watchers, status bar and actual daemon).
  const bridge = Object.assign(Object.create(BridgeServer.prototype), {
    context: { globalState }, _activeProvider: 'claude', _selectedModel: '', _callbacks: [],
    _workspacePath: cwd, _reqId: 0, _log: log, _logAppendLine: log.appendLine,
    _bridgeProcess: { stdin: { write: line => writes.push(JSON.parse(line)) } },
    _fileUndo: { observe() {} },
    _runtimeContext: { enrichSendParams() {} }, _settingsStore: { getAutoOpenFileEnabled: () => false },
    _historyService: new HistoryService({ globalState }, log, () => {}, () => cwd),
    _usageStatistics: { recordUsage() {}, postUsageUpdate() {} }, _updateStatusBarItem() {},
    _pendingWebviews: new Map(), _requestProvider: new Map(), _requestEvents: new Map(),
    _textRequestResolvers: new Map(), _lastSessionId: new Map(), _lastModel: new Map(),
    _reqIdToUserInputAsTyped: new Map(), _lastUsage: new Map(), _latestAssistantPreview: new Map(),
    _turnMessageBuffer: new Map(), _contentStarted: new Set(), _streamStarted: new Set(),
  });
  bridge._slashCommands = new SlashCommandService(() => cwd, () => bridge.getActiveProvider(), log);
  return { bridge, webview, messages, writes, state, logs };
}
