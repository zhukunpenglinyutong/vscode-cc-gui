// Track invocations rather than prompt contents to catch a second submission.
const { appendFileSync } = require('node:fs');
const { join } = require('node:path');
const { createInterface } = require('node:readline');

appendFileSync(join(__dirname, 'commands'), process.argv[2] + '\n');
if (process.argv[2] === 'app-server') {
  let scenario;
  createInterface({ input: process.stdin }).on('line', (line) => {
    const { id, method, params } = JSON.parse(line);
    if (!id) return;
    if (method === 'thread/resume') scenario = params.threadId;
    if (method === 'turn/start' && scenario === 'wait') {
      console.log(JSON.stringify({ method: 'turn/started', params: {} }));
      return;
    }
    if (method === 'turn/start' && scenario === 'exit') process.exit(1);
    if (method === 'turn/start' || scenario === 'unsupported') {
      console.log(JSON.stringify({ id, error: { message: 'synthetic refusal' } }));
    } else {
      console.log(JSON.stringify({ id, result: {} }));
    }
  });
} else {
  process.stdin.resume();
}
