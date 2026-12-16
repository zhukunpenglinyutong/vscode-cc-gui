// Minimal standalone stdio peer for the persistent ZCode transport.
const { createInterface } = require('node:readline');
let previous;
createInterface({ input: process.stdin }).on('line', (line) => {
  const { method, params, id } = JSON.parse(line);
  console.log(JSON.stringify({ id, result: {} }));
  if (method !== 'session/send') return;
  const send = (type, turnId, payload = {}) => console.log(JSON.stringify({
    method: 'session/event', params: { sessionId: params.sessionId, type, turnId, payload },
  }));
  if (previous) send('turn.completed', previous);
  send('turn.started', id);
  if (previous) {
    send('model.streaming', previous, { kind: 'text_delta', delta: 'stale' });
    send('turn.completed', previous);
  }
  send('model.streaming', id, { kind: 'text_delta', delta: 'current' });
  send('turn.completed', id);
  previous = id;
});
