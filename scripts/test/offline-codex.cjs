// Synthetic stdio peer for both installed Codex transports. No network or tools.
const { randomUUID } = require('node:crypto');
const { createInterface } = require('node:readline');

const send = event => console.log(JSON.stringify(event));
const usage = { input_tokens: 34, output_tokens: 13 };
let thread = randomUUID();
const reply = hold => 'Codex ' + (hold ? '等待停止' : '离线回复') + ' ' + thread.slice(0, 8);

if (process.argv[2] === 'app-server') {
  createInterface({ input: process.stdin }).on('line', line => {
    const { method, id, params } = JSON.parse(line);
    if (id === undefined) return;
    if (method === 'thread/resume') thread = params.threadId;
    send({ id, result: { thread: { id: thread } } });
    if (method !== 'turn/start') return;
    const hold = params.input.some(block => /hold/i.test(block.text));
    send({ method: 'item/agentMessage/delta', params: { itemId: 'offline', delta: reply(hold) } });
    if (!hold) send({ method: 'turn/completed', params: { turn: { usage } } });
  });
} else if (process.argv[2] === 'exec') {
  let prompt = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => { prompt += chunk; });
  process.stdin.on('end', () => {
    const hold = /hold/i.test(prompt);
    send({ type: 'thread.started', thread_id: thread });
    send({ type: 'item.completed', item: { type: 'agent_message', id: 'offline', text: reply(hold) } });
    if (hold) setInterval(() => {}, 60_000);
    else send({ type: 'turn.completed', usage });
  });
}
