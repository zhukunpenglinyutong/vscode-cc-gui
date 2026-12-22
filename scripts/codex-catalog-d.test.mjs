import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { repairProfile } from './test/repair-profile.mjs';
import { delayedReply } from './test/delayed-reply.mjs';
import { loadHost } from './test/load-host.mjs';

function fixture(call, authorized = () => false, confirm = async () => 'Apply') {
  const { CodexCatalog } = loadHost('src/bridge/services/CodexCatalog.ts', {
    window: { showWarningMessage: confirm }, workspace: { isTrusted: true },
  });
  const messages = [];
  const webview = { postMessage: msg => messages.push(msg) };
  const binding = { provider: 'codex', page: { view: webview }, cwd: '/P', status: 'Idle' };
  const catalog = new CodexCatalog(call, authorized);
  const send = (event, payload, confirmed = true) => {
    assert.equal(catalog.supports(event), true);
    return catalog.handle({ event, webview, confirmed,
      content: typeof payload === 'string' ? payload : JSON.stringify(payload) }, binding);
  };
  function result(name = 'onCodexNativeData') {
    const last = messages.findLast(msg => msg.name === name);
    assert.ok(last);
    return JSON.parse(last.args[0]);
  }
  return { send, result, binding, catalog, messages };
}

test('native model pages grant Ultra only after the final page to this binding and obsolete reads cannot resurrect it', async () => {
  const delayed = delayedReply();
  const row = { id: 'native', supportedReasoningEfforts: ['high', { reasoningEffort: 'ultra' }] };
  const pages = [delayed.promise, { data: [row, { ...row, id: 'hidden', hidden: true }], nextCursor: 'cursor' },
    { data: [{ id: 'ordinary' }], nextCursor: null }, { data: [], nextCursor: 'cycle' }, { data: [row], nextCursor: 'cycle' }];
  const calls = [];
  const { send, result, binding, catalog } = fixture(async (owner, method, params) => {
    calls.push([owner, method, params]);
    return pages.shift();
  });
  const list = (requestId, cursor) => send('codex_native_list_models', { requestId, params: { cursor } });
  const slow = list('stale');
  await list('new');
  assert.equal(result().requestId, 'new');
  assert.equal(result().nextCursor, 'cursor');
  assert.equal(catalog.allowsEffort(binding, 'native', 'ultra'), false);
  await list('new', 'cursor');
  assert.deepEqual(calls.at(-1), [binding, 'codex.listModels', { params: { cursor: 'cursor' } }]);
  assert.equal(catalog.allowsEffort(binding, 'native', 'ultra'), true);
  assert.equal(catalog.allowsEffort({ ...binding }, 'native', 'ultra'), false);
  assert.equal(catalog.allowsEffort(binding, 'hidden', 'ultra'), false);
  assert.equal(catalog.allowsEffort(binding, 'ordinary', 'ultra'), false);
  await list('next');
  await list('next', 'cycle');
  assert.ok(result().error);
  delayed.resolve({ data: [row] });
  await slow;
  assert.equal(catalog.allowsEffort(binding, 'native', 'ultra'), false);
  assert.equal(catalog.allowsEffort(binding, 'ordinary', 'medium'), true);
  await send('codex_native_list_models', { requestId: 'forged', params: { cwd: '/Q' } });
  assert.equal(calls.length, 5);
});

test('one damaged skill does not poison valid candidates or authorize fabricated skill paths', async () => {
  const valid = { name: 'review', path: '/P/.agents/skills/review/SKILL.md' };
  const { send, result, catalog, binding } = fixture(async (owner, method, params) => {
    assert.equal(method, 'codex.listSkills');
    assert.deepEqual(params, { params: { forceReload: true } });
    return { data: [{ cwd: owner.cwd, skills: [{ ...valid, scope: 'repo' }, {}, null, { ...valid, name: 'off', enabled: false }],
      errors: [{ message: 'private data' }] }] };
  });
  await send('codex_native_list_skills', { requestId: 'a', params: { forceReload: true } });
  assert.equal(result().data[0].skills[0].name, 'review');
  assert.equal(result().data[0].skills[0].scope, 'repo');
  assert.doesNotMatch(JSON.stringify(result()), /private data/);
  assert.deepEqual(catalog.skills(binding, [valid]), [valid]);
  assert.deepEqual(catalog.skills(binding), []);
  assert.equal(catalog.skills(binding, [{ ...valid, path: '/other' }]), undefined);
  assert.equal(catalog.skills(binding, [{ ...valid, name: 'off' }]), undefined);
});

test('Codex rejects a skill catalog from a different working directory', async () => {
  const skill = { name: 'review', path: '/Q/.agents/skills/review/SKILL.md' };
  const { send, result, catalog, binding } = fixture(async () => ({
    data: [{ cwd: '/Q', skills: [skill] }]
  }));
  await send('codex_native_list_skills', { requestId: 'different' });
  assert.ok(result().error);
  assert.equal(result().data, undefined);
  assert.equal(catalog.skills(binding, [skill]), undefined);
});

test('reloads and invalidation drop pending native grants and never publish to stale pages', async () => {
  const pending = delayedReply();
  const { send, catalog, binding, messages } = fixture(() => pending.promise);
  const read = send('codex_native_list_models', { requestId: 'old' });
  binding.page.view = {};
  pending.resolve({ data: [{ id: 'other', supportedReasoningEfforts: ['ultra'] }] });
  await read;
  assert.equal(catalog.allowsEffort(binding, 'other', 'ultra'), false);
  assert.equal(messages.length, 0);
});

test('MCP status returns safe fields only, reload failure is correlated and retryable', async () => {
  const methods = [];
  const { send, result } = fixture(async (_, method) => {
    methods.push(method);
    if (method === 'codex.getMcpStatus') return { data: [{ name: 'fixture', runtimeStatus: 'connected',
      tools: { echo: { secret: 'do-not-copy' } }, config: 'do-not-copy' }] };
    if (methods.length === 2) throw new Error('do-not-copy');
    return {};
  });
  await send('codex_native_mcp_status', { requestId: 'status' });
  assert.equal(result().data[0].name, 'fixture');
  assert.doesNotMatch(JSON.stringify(result()), /do-not-copy/);
  await send('codex_native_mcp_reload', { requestId: 'bad' });
  assert.equal(result().requestId, 'bad');
  assert.ok(result().error);
  assert.doesNotMatch(JSON.stringify(result()), /do-not-copy/);
  await send('codex_native_mcp_reload', { requestId: 'retry' });
  assert.equal(result().error, undefined);
  assert.deepEqual(methods, ['codex.getMcpStatus', 'codex.reloadMcp', 'codex.reloadMcp']);
});

test('quota clears old readings on failure and does not report a missing period as zero', async () => {
  const responses = [{ rateLimits: { planType: 'plus', primary: { usedPercent: 10, windowDurationMins: 10080,
    resetsAt: 4102444800 } } }, {}, { reasonCode: 'api_key_mode' }];
  const { send, result, messages } = fixture(async (_, method) => {
    assert.equal(method, 'codex.getRateLimits');
    if (!responses.length) throw new Error('secret');
    return responses.shift();
  });
  const quota = async id => {
    await send('get_codex_subscription_quota', id);
    assert.equal(messages.at(-1).args[1], id);
    return result('updateCodexSubscriptionQuota');
  };
  const value = await quota('1');
  assert.equal(value.windows.weekly.remainingPercent, 90);
  assert.equal(value.windows.weekly.resetsAt, 4102444800000);
  assert.equal(value.windows.fiveHour.usedPercent, null);
  assert.equal((await quota('2')).status, 'unavailable');
  assert.equal((await quota('3')).reasonCode, 'api_key_mode');
  assert.equal((await quota('4')).status, 'unavailable');
  assert.doesNotMatch(JSON.stringify(messages), /secret/);
});

function profile(t, confirm) {
  const { env, root } = repairProfile();
  const old = process.env.CODEX_HOME;
  process.env.CODEX_HOME = env.CODEX_HOME;
  t.after(() => {
    if (old === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = old;
    rmSync(root, { recursive: true, force: true });
  });
  let authorized = true;
  const host = fixture(async () => { assert.fail('configuration must not invoke the CLI'); }, () => authorized, confirm);
  const path = join(env.CODEX_HOME, 'config.toml');
  const source = '# keep\r\n[mcp_servers.demo]\r\ncommand = "fixture"\r\nenabled = true # keep this too\r\n'
    + 'other = "external"\r\n[mcp_servers.demo.env]\r\nSECRET = "synthetic"\r\n[other]\r\nvalue = 1\r\n';
  writeFileSync(path, source);
  const list = async () => {
    await host.send('get_codex_mcp_servers', { requestId: 'config' });
    return host.result();
  };
  return { ...host, path, source, read: () => readFileSync(path, 'utf8'), list, revoke: () => { authorized = false; } };
}

test('MCP writes consume a page-bound version and preserve unrelated fields, nested secrets, comments and CRLF', async t => {
  const { list, send, source, read, messages, revoke } = profile(t);
  const { version, data } = await list();
  assert.ok(version);
  assert.deepEqual(data.map(row => row.name), ['demo']);
  assert.doesNotMatch(JSON.stringify(messages), /synthetic|fixture/);
  const toggle = { version, id: 'demo', enabled: false };
  assert.equal(await send('toggle_codex_mcp_server', toggle, false), false);
  assert.equal(read(), source);
  assert.equal(await send('toggle_codex_mcp_server', toggle), true);
  assert.equal(read(), source.replace('enabled = true', 'enabled = false'));
  assert.equal(await send('toggle_codex_mcp_server', { ...toggle, enabled: true }), false);
  const before = read();
  const credentials = { version: (await list()).version, id: 'demo', server: { command: 'replace' } };
  assert.equal(await send('update_codex_mcp_server', credentials), false);
  assert.equal(read(), before);
  const latest = await list();
  revoke();
  assert.equal(await send('toggle_codex_mcp_server', { version: latest.version, id: 'demo', enabled: true }), false);
  assert.equal(read(), before);
  assert.ok((await list()).error);
});

test('MCP add/update/delete use verified targets and do not erase the original config', async t => {
  const { list, send, read, source } = profile(t);
  const change = async (event, server) => send(event, { version: (await list()).version, id: 'mine', server });
  assert.equal(await change('add_codex_mcp_server', { command: 'fixture', args: ['one', 'two'] }), true);
  assert.ok(read().startsWith(source));
  assert.match(read(), /args = \["one","two"\]/);
  const before = read();
  assert.equal(await change('add_codex_mcp_server', { url: 'https://example.invalid' }), false);
  assert.equal(await change('update_codex_mcp_server', { command: 'changed', env: { TOKEN: 'x' } }), false);
  assert.equal(read(), before);
  assert.equal(await change('update_codex_mcp_server', { command: 'changed', args: [] }), true);
  assert.match(read(), /command = "changed"/);
  assert.equal(await change('delete_codex_mcp_server'), true);
  assert.ok(read().startsWith(source));
  assert.doesNotMatch(read(), /mcp_servers.mine/);
});

test('MCP handles an empty group header and preserves comments when adding a switch', async t => {
  const { list, send, path, read } = profile(t);
  const source = '[mcp_servers]\r\n[mcp_servers.demo]\r\ncommand = "fixture" # keep here\r\n[other]\r\nvalue = 2\r\n';
  writeFileSync(path, source);
  const { version } = await list();
  assert.equal(await send('toggle_codex_mcp_server', { version, id: 'demo', enabled: false }), true);
  assert.equal(read(), source.replace('[other]', 'enabled = false\r\n[other]'));
});

test('a superseded confirmation cannot write even if the newer operation was cancelled', async t => {
  const pending = delayedReply();
  let count = 0;
  const { list, send, source, read } = profile(t, () => ++count === 1 ? pending.promise : undefined);
  const first = send('toggle_codex_mcp_server', { version: (await list()).version, id: 'demo', enabled: false });
  assert.equal(await send('toggle_codex_mcp_server', { version: (await list()).version, id: 'demo', enabled: false }), false);
  pending.resolve('Apply');
  assert.equal(await first, false);
  assert.equal(read(), source);
});

test('MCP rejects edits made during confirmation, stale pages, damaged TOML and links', async t => {
  const confirmation = delayedReply();
  const { list, send, path, source, read, binding } = profile(t, () => confirmation.promise);
  const toggle = async () => send('toggle_codex_mcp_server', { version: (await list()).version, id: 'demo', enabled: false });
  const pending = toggle();
  await new Promise(resolve => setImmediate(resolve));
  writeFileSync(path, source + '# user edit');
  confirmation.resolve('Apply');
  assert.equal(await pending, false);
  assert.equal(read(), source + '# user edit');
  writeFileSync(path, '[broken');
  assert.ok((await list()).error);
  assert.equal(read(), '[broken');
  if (process.platform !== 'win32') {
    rmSync(path);
    writeFileSync(path + '.target', source);
    symlinkSync(path + '.target', path);
    assert.ok((await list()).error);
    assert.equal(read(), source);
  }
  binding.page.view = {};
  assert.equal(await send('get_codex_mcp_servers', { requestId: 'old' }), false);
});
