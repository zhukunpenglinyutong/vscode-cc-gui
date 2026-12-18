import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { loadHost } from './test/load-host.mjs';

test('F1 preview routes only well-formed requests for the bound CLI in a trusted directory', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'cli-models-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const workspace = { isTrusted: true };
  const { previewRoute } = loadHost('src/bridge/handlers/ClaudePreviewHandler.ts', { workspace });
  const binding = { provider: 'grok', workspace: cwd, cwd };
  const route = content => previewRoute({ event: 'get_cli_models', content }, binding, '', false);
  const request = { provider: 'grok', requestId: 'models-first' };
  const valid = JSON.stringify(request);
  assert.equal(route(valid), 'dispatch');
  for (const bad of ['grok', '{', '{}', JSON.stringify({ ...request, provider: 'zcode' }),
    JSON.stringify({ ...request, requestId: 'models-\n' }), JSON.stringify({ ...request, requestId: 1 })]) {
    assert.equal(route(bad), false);
  }
  workspace.isTrusted = false;
  assert.equal(route(valid), false);
});

test('F1 catalog subprocesses supersede only earlier queries on the same page', async () => {
  const workspace = { getConfiguration: () => ({ get: () => process.execPath }) };
  const queries = [];
  const child_process = {
    execFile(node, args, options, callback) {
      if (args[0].endsWith('cli-probe.mjs')) {
        callback(null, JSON.stringify({ path: join(tmpdir(), 'grok'), version: '1.3.2' }));
      } else {
        queries.push({ args, callback, signal: options.signal });
      }
      return {};
    },
  };
  const { CliModelsHandler } = loadHost('src/bridge/handlers/CliModelsHandler.ts', { workspace }, { child_process });
  const handler = new CliModelsHandler({ extensionContext: { extensionPath: tmpdir() },
    callbacks: { getActiveProvider: () => 'grok' } });
  const results = [];
  const page = name => ({ postMessage: ({ name: callback, args }) => {
    assert.equal(callback, 'setCliModels');
    results.push({ name, ...JSON.parse(args[0]) });
  } });
  const a = page('a'), b = page('b');
  const load = (webview, requestId, provider = 'grok') => handler.handle({
    event: 'get_cli_models', webview, content: JSON.stringify({ provider, requestId }),
  });
  assert.equal(await load(a, 'models-wrong', 'zcode'), false);
  assert.equal(await load(a, 'models-1'), true);
  assert.equal(await load(b, 'models-b'), true);
  assert.equal(await load(a, 'models-2'), true);
  assert.equal(queries.length, 3);
  assert.equal(queries[0].signal.aborted, true);
  assert.equal(queries[1].signal.aborted, false);
  assert.deepEqual(queries[2].args.slice(1), ['grok', 'listModels']);
  queries[2].callback(null, JSON.stringify({ success: true, models: [{ id: 'new' }], requestId: 'forged' }));
  queries[0].callback(new Error('late'));
  queries[1].callback(new Error('private'));
  assert.deepEqual(results.map(({ name, requestId, success }) => [name, requestId, success]),
    [['a', 'models-2', true], ['b', 'models-b', false]]);
  assert.equal(await load(a, 'models-3'), true);
  handler.release(a);
  assert.equal(queries[3].signal.aborted, true);
  queries[3].callback(null, JSON.stringify({ success: true, models: [{ id: 'late' }] }));
  assert.equal(results.length, 2);
  assert.doesNotMatch(JSON.stringify(results), /late|private|forged/);
});
