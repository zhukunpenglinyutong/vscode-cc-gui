import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createChatHost } = require('../scripts/test/stream-c.mjs');
const { loadHost } = require('../scripts/test/load-host.mjs');

// Real page bootstrap + BridgeServer with synthetic workspace and daemon I/O.
// Limit ingress to this test's chat protocol: no settings or SDK installation.
export function mountHost(window, history) {
  const { bridge, webview, writes, dispose } = createChatHost();
  bridge.context.storageUri = { fsPath: bridge._workspacePath };
  const { pageBootstrap } = loadHost('src/bridge/pageBootstrap.ts');
  const events = [];
  const historyActions = new Set();
  const held = [];
  let pause = false;
  if (history) {
    // Only the disk boundary is synthetic. Use the real list selection, switch,
    // transcript window, directory, paging and presentation acknowledgements.
    const { sessionId, title, rows } = history;
    bridge._historyService.claudeDirectory = () => bridge._workspacePath;
    bridge._historyService.loadHistoryData = (provider, view) => view.postMessage({
      type: 'history_data', content: JSON.stringify({ provider, success: true,
        sessions: [{ sessionId, provider, title, messageCount: rows.length }] }),
    });
    bridge._historyService.readClaudePreview = async id => id === sessionId
      ? { rows: structuredClone(rows), title } : undefined;
    for (const name of ['load_history_data', 'load_session', 'load_turn_directory', 'load_history_turn',
      'load_claude_history_page', 'history_dom_committed', 'history_render_complete']) historyActions.add(name);
  }
  const deliver = data => queueMicrotask(() => window.dispatchEvent(new window.MessageEvent('message', { data })));
  webview.postMessage = message => {
    const data = structuredClone(message);
    if (pause && data.type === 'history_part') held.push(data);
    else deliver(data);
    return true;
  };
  let state;
  const acquire = () => ({
    getState: () => state,
    setState(value) { state = structuredClone(value); },
    postMessage(data) {
      const name = data.payload?.split(':')[0] ?? data.type;
      events.push(name);
      if (name === 'get_dependency_status') {
        webview.postMessage({ type: 'update_dependency_status', content: JSON.stringify({
          'claude-sdk': { status: 'installed', version: '0.3.0' },
        }) });
      }
      if (historyActions.has(name) || ['page_open', 'frontend_ready', 'create_new_session', 'send_message', 'send_message_with_attachments',
        'get_session_suppliers', 'queue_recovery', 'ask_side_question', 'cancel_side_question',
        'steerCapabilitiesRequest', 'steer_message', 'interrupt_session'].includes(name)) {
        void bridge.handleWebviewMessage(data, webview);
      }
    },
  });
  compileFunction(pageBootstrap, ['window', 'acquireVsCodeApi', 'CustomEvent'])(window, acquire, window.CustomEvent);
  return {
    events, writes,
    get presentation() { return bridge._sessions.get(webview)?.history; },
    get heldParts() { return held.length; },
    holdParts() { pause = true; },
    deliverParts({ dropFirst = false } = {}) {
      pause = false;
      if (dropFirst) held.shift();
      for (const part of held.splice(0)) deliver(part);
    },
    reply(id, result) {
      const owner = bridge._sessions.get(webview);
      const packet = { id, done: true, success: true, result };
      if (!bridge._sideQuestions?.packet(owner, packet)) bridge._claudeStream.packet(owner, packet);
    },
    receipt(details) {
      bridge._claudeStream.packet(bridge._sessions.get(webview), { id: '', type: 'daemon', event: 'steer_result', details });
    },
    line(id, line) { bridge._handleDaemonLine({ id, line }); },
    done(id) { bridge._handleDaemonLine({ id, done: true, success: true }); },
    dispose() {
      window.dispatchEvent(new window.Event('pagehide'));
      dispose();
    },
  };
}
