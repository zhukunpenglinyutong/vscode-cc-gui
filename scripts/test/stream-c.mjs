import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bridgeFixture } from './bridge-fixture.mjs';
import { loadHost } from './load-host.mjs';

export function createChatHost() {
  const cwd = mkdtempSync(join(tmpdir(), 'stream-c-'));
  const fixture = bridgeFixture(cwd, {}, {
    isTrusted: true,
    getConfiguration: () => ({ inspect: () => ({}), get: (_key, fallback) => fallback }),
  });
  const { bridge, webview } = fixture;
  const { UsageStatisticsService } = loadHost('src/bridge/services/UsageStatisticsService.ts');
  bridge._usageStatistics = new UsageStatisticsService(bridge.context, () => cwd);
  bridge._preview = true;
  bridge._dispatcher = bridge._createDispatcher();
  return { ...fixture, binding: bridge._sessions.get(webview), dispose() {
    bridge.unregisterWebview(webview);
    rmSync(cwd, { recursive: true, force: true });
  } };
}

export async function readyChat(t) {
  const host = createChatHost();
  const { bridge, webview, messages } = host;
  t.after(host.dispose);
  const send = await openPage(bridge, webview);
  messages.length = 0;
  return { ...host, send };
}

export async function openPage(bridge, webview) {
  let counter = 0;
  await bridge.handleWebviewMessage({ type: 'page_open', epoch: 1 }, webview);
  await bridge.handleWebviewMessage({ type: 'bridge', payload: 'frontend_ready:', epoch: 1 }, webview);
  return (event, data, turnId) => bridge.handleWebviewMessage({
    type: 'bridge', epoch: 1, revision: 1, turnId, requestId: String(++counter),
    payload: event + ':' + (data ? JSON.stringify(data) : ''),
  }, webview);
}
