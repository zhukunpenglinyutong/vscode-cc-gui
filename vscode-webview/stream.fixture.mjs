import { compileFunction } from 'node:vm';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createChatHost } = require('../scripts/test/stream-c.mjs');
const { loadHost } = require('../scripts/test/load-host.mjs');

// Real page bootstrap + BridgeServer with synthetic workspace and daemon I/O.
// Limit ingress to this test's chat protocol: no settings or SDK installation.
export function mountHost(window) {
  const { bridge, webview, writes, dispose } = createChatHost();
  const { pageBootstrap } = loadHost('src/bridge/pageBootstrap.ts');
  const events = [];
  webview.postMessage = message => {
    const data = structuredClone(message);
    queueMicrotask(() => window.dispatchEvent(new window.MessageEvent('message', { data })));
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
      if (['page_open', 'frontend_ready', 'send_message', 'send_message_with_attachments',
        'steerCapabilitiesRequest', 'steer_message', 'interrupt_session'].includes(name)) {
        void bridge.handleWebviewMessage(data, webview);
      }
    },
  });
  compileFunction(pageBootstrap, ['window', 'acquireVsCodeApi', 'CustomEvent'])(window, acquire, window.CustomEvent);
  return {
    events, writes,
    reply(id, result) {
      bridge._claudeStream.packet(bridge._sessions.get(webview), { id, done: true, success: true, result });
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
