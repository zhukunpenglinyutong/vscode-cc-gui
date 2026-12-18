// Run explicitly. Only a loopback Responses endpoint is configured.
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { openPage, waitFor } from './runtime-c-host.mjs';
import { realCli } from './native-cli-profile.mjs';

function respond(response, item) {
  const id = 'resp_' + randomUUID();
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  for (const event of [
    { type: 'response.created', response: { id, status: 'in_progress' } },
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id, status: 'completed', output: [item],
      usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 } } },
  ]) response.write('event: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n');
  response.end();
}

test('real CLI uses the host approval route, then resumes cold without another model request', { timeout: 90000 }, async t => {
  let requests = 0;
  const server = createServer((req, res) => {
    req.resume();
    if (req.method !== 'POST' || req.url !== '/v1/responses') return res.writeHead(404).end();
    requests++;
    respond(res, requests === 1
      ? { type: 'function_call', id: 'fc_' + randomUUID(), call_id: 'question', name: 'request_user_input',
        arguments: JSON.stringify({ questions: [{ id: 'color', header: 'Test', question: 'Color?',
          options: [{ label: 'Blue', description: 'B' }, { label: 'Green', description: 'G' }] }] }), status: 'completed' }
      : { type: 'message', id: 'msg_' + randomUUID(), role: 'assistant', status: 'completed',
        content: [{ type: 'output_text', text: 'Local response ' + requests, annotations: [] }] });
  });
  t.after(() => { server.closeAllConnections(); server.close(); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const model = 'gpt-6.1-sol';
  const { bridge, config, settings } = await realCli(t,
    'model = "' + model + '"\nmodel_provider = "fixture"\n' +
    'model_providers.fixture.name = "Local"\nmodel_providers.fixture.requires_openai_auth = false\n' +
    'model_providers.fixture.base_url = "http://127.0.0.1:' + server.address().port + '/v1"\n' +
    'model_providers.fixture.wire_api = "responses"\nmodel_providers.fixture.request_max_retries = 0\n');
  const page = openPage(bridge);
  await page.reload();
  assert.ok(await page.send('create_new_session', { provider: 'codex', model }));
  assert.ok(await page.send('set_codex_collaboration_mode', 'plan'));
  assert.ok(await page.send('send_message', { text: 'Ask for a color.', model }));
  const pending = () => page.messages.filter(m => m.name === 'onCodexRuntimeEvent')
    .map(m => JSON.parse(m.args[0])).find(e => e.kind === 'interactionRequested');
  await waitFor('native question', pending);
  const { interactionKey, dialogToken, deliverySequence } = pending();
  assert.ok(await page.send('codex_interaction_response', { interactionKey, dialogToken, deliverySequence,
    result: { answers: { color: { answers: ['Blue'] } } } }));
  await waitFor('completion', () => page.active().length === 0);
  const snapshot = () => JSON.parse(page.messages.findLast(m => m.name === 'updateMessages').args[0]);
  assert.ok(snapshot().some(row => row.content === 'Local response 2'));
  const threadId = page.binding().sessionId;
  assert.ok(threadId);
  assert.ok(await page.send('codex_release_thread', { threadId }));
  assert.ok(await page.send('send_message', { text: 'Continue.', model }));
  await waitFor('continuation', () => page.active().length === 0);
  assert.equal(page.binding().sessionId, threadId);
  assert.ok(snapshot().some(row => row.content === 'Local response 3'));
  assert.equal(requests, 3);
  assert.equal(readFileSync(config, 'utf8'), settings);
});
