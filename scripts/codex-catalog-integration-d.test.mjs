import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { delayedReply } from './test/delayed-reply.mjs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

for (const legacy of [false, true]) {
  test('Codex catalog from isolated daemon to owning page and back, ' + (legacy ? 'legacy' : 'current'), async t => {
    const { bridge, vscode, root, env } = activatePreview(t, process.env.CCGUI_PACKAGED, legacy);
    const page = openPage(bridge);
    const other = openPage(bridge);
    await page.reload();
    await other.reload();
    vscode.workspace.isTrusted = true;
    assert.equal(await page.send('create_new_session', { provider: 'codex', transitionToken: 'switch' }), true);
    const request = async (event, requestId, params) => {
      assert.equal(await page.send(event, { requestId, params }), true);
      const result = page.messages.filter(m => m.name === 'onCodexNativeData')
        .map(m => JSON.parse(m.args[0])).find(row => row.requestId === requestId);
      assert.equal(result?.requestType, event);
      return result;
    };
    const models = await request('codex_native_list_models', 'models-1');
    assert.equal(models.data.find(row => row.id === 'fixture-ultra').supportedReasoningEfforts.includes('ultra'), !legacy);
    const skills = await request('codex_native_list_skills', 'skills-1', { forceReload: true });
    assert.equal(skills.data[0].skills[0].name, 'fixture-review');
    assert.ok(skills.data[0].errors.length);
    assert.equal(await page.send('send_message', { text: 'wrong skill', codexSettings: {
      skills: [{ name: 'fixture-review', path: '/forged' }] } }), false);
    assert.equal(await page.send('send_message', { text: 'unsupported', model: 'gpt-5.4', reasoningEffort: 'ultra' }), false);
    const probe = { text: '$fixture-review verify-skill-input', model: 'fixture-ultra', reasoningEffort: legacy ? 'high' : 'ultra' };
    assert.equal(await page.send('send_message', probe), false);
    const skillFailure = join(root, 'P', 'skill-error');
    writeFileSync(skillFailure, '', { flag: 'wx' });
    assert.ok((await request('codex_native_list_skills', 'failed', { forceReload: true })).error);
    assert.equal(await page.send('send_message', { ...probe, codexSettings: { skills: skills.data[0].skills } }), false);
    assert.match(page.messages.findLast(m => m.name === 'addToast').args[0], /Settings.*Skills.*retry/);
    assert.equal(page.active().length, 0);
    rmSync(skillFailure);
    assert.ok((await request('codex_native_list_skills', 'retry', { forceReload: true })).data[0].skills.length);
    assert.equal(await page.send('send_message', { ...probe, codexSettings: { skills: skills.data[0].skills } }), true);
    await waitFor('catalog-based submission', () => !page.active().length);
    const servers = await request('codex_native_mcp_status', 'mcp-1');
    assert.deepEqual(servers.data[0].tools, ['echo']);
    const marker = join(root, 'P', 'mcp-error');
    assert.equal(existsSync(marker), false);
    writeFileSync(marker, '', { flag: 'wx' });
    assert.ok((await request('codex_native_mcp_reload', 'mcp-error')).error);
    rmSync(marker);
    assert.equal((await request('codex_native_mcp_reload', 'mcp-retry')).error, undefined);
    assert.equal(await page.send('get_codex_subscription_quota', '1'), true);
    const quota = page.messages.find(m => m.name === 'updateCodexSubscriptionQuota');
    assert.equal(quota.args[1], '1');
    const snapshot = JSON.parse(quota.args[0]);
    assert.equal(snapshot.status, legacy ? 'unavailable' : 'ok');
    assert.equal(snapshot.windows.weekly.usedPercent, legacy ? null : 59);
    const { version } = await request('get_codex_mcp_servers', 'settings');
    const file = join(env.CODEX_HOME, 'config.toml');
    const before = readFileSync(file, 'utf8');
    const server = { id: 'mine', version, server: { command: 'fixture' } };
    vscode.window.showWarningMessage = async () => 'Apply';
    assert.equal(await other.send('add_codex_mcp_server', server), false);
    assert.equal(readFileSync(file, 'utf8'), before);
    assert.equal(await page.send('add_codex_mcp_server', server), true);
    assert.ok(readFileSync(file, 'utf8').startsWith(before));
    assert.match(readFileSync(file, 'utf8'), /mcp_servers.mine/);
    assert.equal(other.messages.some(m => ['onCodexNativeData', 'updateCodexSubscriptionQuota'].includes(m.name)), false);
  });
}

test('Codex fallback scans the bound workspace only and never grants a native skill', async t => {
  const { bridge, vscode, root, env } = activatePreview(t, process.env.CCGUI_PACKAGED);
  const page = openPage(bridge);
  const other = openPage(bridge);
  vscode.workspace.isTrusted = true;
  await page.reload();
  await other.reload();
  assert.equal(page.messages.some(m => m.type === 'update_dollar_commands'), false);
  const skill = (workspace, name) => {
    const folder = join(root, workspace, '.agents', 'skills', name);
    mkdirSync(folder, { recursive: true });
    const path = join(folder, 'SKILL.md');
    writeFileSync(path, '---\nname: ' + name + '\ndescription: synthetic\n---\n');
    return path;
  };
  const path = skill('P', 'review');
  skill('Q', 'other');
  skill('.', 'parent');
  const disabled = skill('P', 'disabled');
  writeFileSync(join(env.CODEX_HOME, 'config.toml'),
    '[[skills.config]]\npath = ' + JSON.stringify(disabled) + '\nenabled = false\n');
  assert.equal(await page.send('create_new_session', { provider: 'codex', transitionToken: 'switch' }), true);
  const scan = { requestId: 'scan-1', cwd: join(root, 'Q') };
  assert.equal(await page.send('codex_scan_skills', scan), true);
  const response = page.messages.filter(m => m.type === 'update_dollar_commands')
    .map(m => JSON.parse(m.content)).find(m => m.requestId === scan.requestId);
  assert.deepEqual(response.commands.map(item => item.name), ['$review']);
  assert.equal(await page.send('send_message', { text: '$review', codexSettings: { skills: [{ name: 'review', path }] } }), false);
  writeFileSync(join(env.CODEX_HOME, 'config.toml'), '[invalid');
  assert.equal(await page.send('codex_scan_skills', { requestId: 'bad-config' }), false);
  const error = JSON.parse(page.messages.findLast(m => m.type === 'update_dollar_commands').content);
  assert.equal(error.requestId, 'bad-config');
  assert.ok(error.error);
  assert.equal(error.commands, undefined);
  assert.equal(await other.send('codex_scan_skills', scan), false);
  assert.equal(await page.send('codex_scan_skills', { requestId: '' }), false);
  vscode.workspace.isTrusted = false;
  assert.equal(await page.send('codex_scan_skills', { requestId: 'scan-2' }), false);
  assert.ok(!JSON.stringify(other.messages).includes('scan-1'));
  assert.ok(!JSON.stringify(page.messages).includes('scan-2'));
});

test('Codex accepts the canonical cwd reported by the CLI for a workspace alias', async t => {
  const { bridge, vscode, root } = activatePreview(t, process.env.CCGUI_PACKAGED);
  const alias = join(root, 'P', 'linked');
  symlinkSync(join(root, 'P'), alias, 'junction');
  const page = openPage(bridge, { provider: 'codex', cwd: alias });
  vscode.workspace.isTrusted = true;
  await page.reload();
  assert.equal(await page.send('codex_native_list_skills', { requestId: 'alias' }), true);
  const result = page.messages.filter(m => m.name === 'onCodexNativeData')
    .map(m => JSON.parse(m.args[0])).find(row => row.requestId === 'alias');
  assert.equal(result.error, undefined);
  assert.equal(result.data[0].skills[0].scope, 'repo');
});

test('Codex rechecks skill grants after probing the CLI and releases only newly reserved threads', async t => {
  const { bridge, vscode, root } = activatePreview(t, process.env.CCGUI_PACKAGED);
  const workspace = join(root, 'P');
  const alias = join(workspace, 'current');
  const second = join(workspace, 'second');
  mkdirSync(second);
  symlinkSync(workspace, alias, 'junction');
  const page = openPage(bridge, { provider: 'codex', cwd: alias });
  const other = openPage(bridge);
  vscode.workspace.isTrusted = true;
  await page.reload();
  await other.reload();
  const binding = page.binding();
  binding.sessionId = 'demo-shared';
  await page.send('codex_native_list_skills', { requestId: 'initial' });
  const catalog = JSON.parse(page.messages.findLast(m => m.name === 'onCodexNativeData').args[0]);
  const skills = catalog.data[0].skills;
  const runtime = bridge._codex;
  const state = runtime.runtimes.get(binding);
  const cli = await state.probe;
  const attempts = [];
  const write = bridge._daemons.write.bind(bridge._daemons);
  bridge._daemons.write = (owner, packet, ...rest) => {
    if (packet.method !== 'codex.send') return write(owner, packet, ...rest);
    attempts.push(packet.params.cwd);
    return false;
  };
  for (const change of ['missing', 'redirected', 'supplier']) {
    const held = change === 'supplier';
    if (held) assert.ok(await page.send('codex_preconnect', {}));
    const delay = delayedReply();
    state.probe = delay.promise;
    const before = page.messages.length;
    const send = page.send('send_message', { text: '$fixture-review', codexSettings: { skills } });
    await waitFor('pending CLI probe', () => page.active().length === 1);
    if (held) runtime.supplierChanged(binding);
    else {
      rmSync(alias);
      if (change === 'redirected') symlinkSync(second, alias, 'junction');
    }
    delay.resolve(cli);
    assert.equal(await send, false);
    assert.deepEqual(attempts, []);
    assert.equal(runtime.ownedElsewhere(other.binding(), binding.sessionId), held);
    assert.deepEqual(page.active(), []);
    assert.equal(binding.status, 'Idle');
    const warnings = page.messages.slice(before).filter(m => m.name === 'addToast');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0].args[0], change === 'missing' ? /working directory.*retry/ : /Settings.*Skills.*retry/);
    assert.notEqual(page.messages.findLast(m => m.type === 'bridge_result').code, 'codex_unconfirmed');
    if (!held) {
      if (change === 'redirected') rmSync(alias);
      symlinkSync(workspace, alias, 'junction');
    }
  }
});
