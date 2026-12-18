import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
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
