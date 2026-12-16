import assert from 'node:assert/strict';
import test from 'node:test';
import { bridgeFixture } from './test/bridge-fixture.mjs';

for (const debug of [false, true]) {
  test('bridge logs contain only metadata for sensitive payloads (debug=' + debug + ')', async () => {
    const { bridge, webview, messages, logs } = bridgeFixture('');
    if (!debug) bridge._log = { appendLine() {} };
    const secret = 'sensitive-fixture';
    bridge._dispatcher = { dispatch: async ({ event }) => event !== 'debug_log' };
    for (const payload of [
      'update_provider:' + JSON.stringify({ updates: { settingsConfig: { env: { ANTHROPIC_AUTH_TOKEN: secret } } } }),
      'update_codex_provider:' + JSON.stringify({ updates: { authJson: JSON.stringify({ key: secret }) } }),
      'switch_provider:{' + secret,
      'send_message:' + JSON.stringify({ text: secret }),
      'debug_log:[UI_SEND_ERROR] ' + secret,
    ]) {
      await bridge.handleWebviewMessage({ type: 'bridge', payload }, webview);
    }
    bridge._sendToBridge('send_message', JSON.stringify({
      text: secret, model: secret, streaming: secret, provider: 'claude',
    }), webview);
    bridge._suppressTaskCompletionNotification = new Set();
    bridge._handleDaemonLine({ id: '1', stderr: '[SEND_ERROR] ' + secret });
    bridge._handleDaemonLine({ type: 'daemon', event: 'title_log', message: secret });
    bridge._handleDaemonLine({ id: '1', line: '[SEND_ERROR] ' + JSON.stringify({ error: 'Authorization: Bearer ' + secret }) });
    bridge._handleDaemonLine({ id: '1', line: JSON.stringify({ success: false, error: 'OPENAI_API_KEY=' + secret }) });
    bridge._handleDaemonLine({ id: '1', line: '[SEND_ERROR] ' + JSON.stringify({ error: 'Connection timed out', config: { key: secret } }) });
    bridge._handleDaemonLine({ id: '1', line: '[SEND_ERROR] Context length exceeds 1000 tokens' });
    assert.ok(messages.some(m => m.type === 'send_error' && m.content.includes('1000 tokens')));
    assert.doesNotMatch(JSON.stringify(messages), /sensitive-fixture/);
    assert.ok(messages.some(m => m.type === 'send_error' && m.content.includes('Connection timed out')));
    assert.doesNotMatch(logs.join('\n'), /sensitive-fixture/);
    assert.ok(logs.some(line => line.includes('id=1')));
  });
}
