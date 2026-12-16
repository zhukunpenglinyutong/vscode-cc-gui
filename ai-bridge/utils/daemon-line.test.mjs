import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseDaemonEventJsonLine } from './daemon-line.js';

describe('parseDaemonEventJsonLine', () => {
  it('accepts title_log / title_generated daemon events', () => {
    for (const event of [
      { type: 'daemon', event: 'title_log', level: 'info', message: 'Calling Haiku API, model: deepseek-v4-flash' },
      { type: 'daemon', event: 'title_generated', sessionId: 's1', title: 'Add numbers' },
    ]) {
      assert.deepEqual(parseDaemonEventJsonLine(JSON.stringify(event)), event);
    }
  });

  it('rejects request result envelopes and plain text', () => {
    assert.equal(parseDaemonEventJsonLine(JSON.stringify({ success: true, result: '3' })), null);
    assert.equal(parseDaemonEventJsonLine('[CONTENT_DELTA] "3"'), null);
    assert.equal(parseDaemonEventJsonLine('hello'), null);
    assert.equal(parseDaemonEventJsonLine(JSON.stringify({ type: 'daemon', event: 7 })), null);
    assert.equal(parseDaemonEventJsonLine('{not json'), null);
  });
});
