import test from 'node:test';
import assert from 'node:assert/strict';
import { bridgeFixture } from './test/bridge-fixture.mjs';

// The daemon emits a final snapshot even when content has already streamed.
for (const type of ['assistant', 'result']) {
  for (const streamed of [true, false]) {
    test(`${type} emits text exactly once (streamed=${streamed})`, () => {
      const { bridge, webview, messages } = bridgeFixture('');
      const id = '1';
      bridge._sendToBridge('send_message', JSON.stringify({ text: '1+1' }), webview);
      if (streamed) bridge._handleDaemonLine({ id, line: '[CONTENT_DELTA] "2"' });
      const snapshot = type === 'assistant'
        ? { type, message: { content: [{ type: 'text', text: '2' }] } }
        : { type, result: '2', usage: {} };
      bridge._handleDaemonLine({ id, line: '[MESSAGE] ' + JSON.stringify(snapshot) });
      const text = messages.filter(m => m.type === 'content_delta').map(m => m.content);
      assert.deepEqual(text, ['2']);
      assert.equal(messages.filter(m => m.type === 'stream_start').length, 1);
      assert.equal(messages.filter(m => m.type === 'message_data').length, 1);
    });
  }
}
