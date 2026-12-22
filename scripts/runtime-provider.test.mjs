import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadHost } from './test/load-host.mjs';
import { bridgeFixture } from './test/bridge-fixture.mjs';
import { activatePreview, openPage } from './test/runtime-c-host.mjs';

test('slash commands and send fallbacks respect the actual provider', t => {
  const cwd = mkdtempSync(join(tmpdir(), 'commands-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const skill = join(cwd, '.claude', 'skills', 'demo');
  mkdirSync(skill, { recursive: true });
  writeFileSync(join(skill, 'SKILL.md'), 'Claude instruction');
  const { bridge, webview, messages, writes } = bridgeFixture(cwd);
  bridge._sessions.get(webview).model = 'claude-model';
  for (const provider of ['claude', 'codex', 'grok']) {
    bridge._sendToBridge('send_message', JSON.stringify({ provider, text: '/demo' }), webview);
  }
  assert.deepEqual(writes.map(w => w.params.text), ['Claude instruction', '/demo', '/demo']);
  assert.deepEqual(writes.map(w => w.params.model), ['claude-model', undefined, undefined]);
  assert.deepEqual(writes.map(w => w.params.sandboxMode), [undefined, 'danger-full-access', undefined]);
  for (const provider of ['claude', 'codex', 'grok']) {
    bridge._switch(bridge._sessions.get(webview), provider);
    bridge._slashCommands.refresh(webview);
  }
  const menus = messages.filter(m => m.type === 'update_slash_commands').map(m => JSON.parse(m.content));
  assert.ok(menus[0].some(c => c.name === '/demo'));
  assert.ok(menus[1].some(c => c.name === '/diff'));
  assert.deepEqual(menus[2], []);
  assert.deepEqual(JSON.parse(messages.at(-1).content), []);
});

test('Claude completion and expansion both use the trusted subdirectory of the sending page', async t => {
  const { bridge, vscode, root } = activatePreview(t);
  vscode.workspace.isTrusted = true;
  const child = join(root, 'P', 'child');
  for (const [dir, body] of [[join(root, 'P'), 'parent'], [child, 'child'], [join(root, 'Q'), 'outside']]) {
    const folder = join(dir, '.claude', 'skills', 'demo');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'SKILL.md'), body);
  }
  const sent = [];
  bridge._daemons.write = (_owner, packet) => { sent.push(packet.params); return false; };
  const page = openPage(bridge, { provider: 'claude', cwd: child });
  await page.reload();
  const menu = page.messages.findLast(m => m.type === 'update_slash_commands');
  assert.equal(JSON.parse(menu.content).find(row => row.name === '/demo').description, 'child');
  await page.send('send_message', { text: '/demo' });
  assert.equal(sent.at(-1).text, 'child');
  const outside = openPage(bridge, { provider: 'claude', cwd: join(root, 'Q') });
  await outside.reload();
  assert.ok(!JSON.stringify(outside.messages).includes('outside'));
  assert.equal(await outside.send('send_message', { text: '/demo' }), false);
  assert.equal(sent.length, 1);
});

function templateFixture(provider) {
  const opened = [], warnings = [];
  const window = {
    showInputBox: async () => 'Demo', showQuickPick: async items => items[0],
    showWarningMessage: message => warnings.push(message), showInformationMessage() {},
  };
  const { SessionTemplateService } = loadHost('src/sessionTemplate.ts', { window });
  const { bridge, state, webview } = bridgeFixture('/project', window);
  bridge._switch(bridge._sessions.get(webview), provider).model = 'model-' + provider;
  const service = new SessionTemplateService(bridge.context, bridge, {
    openChatTab: (...args) => {
      opened.push(args);
      bridge._webview = {};
      bridge.registerWebview(bridge._webview, args[1]);
    },
  });
  return { service, bridge, state, opened, warnings };
}

test('unsupported save and stored templates leave the active chat intact', async () => {
  const { service, bridge, state, opened, warnings } = templateFixture('kimi');
  await service.saveCurrentSessionAsTemplate();
  assert.deepEqual(service.getAllTemplates(), []);
  state.set('ccg.session_templates', [{ name: 'old', provider: 'grok', model: 'wrong' }]);
  await service.createSessionFromTemplate();
  assert.equal(bridge.getSelectedModel(), 'model-kimi');
  assert.equal(bridge.getActiveProvider(), 'kimi');
  assert.equal(state.size, 1);
  assert.equal(warnings.length, 2);
  assert.deepEqual(opened, []);
});

for (const provider of ['claude', 'codex']) {
  test(provider + ' template seeds the new tab even if preferences changed', async () => {
    const { service, bridge, opened } = templateFixture(provider);
    await service.saveCurrentSessionAsTemplate();
    const other = bridge._switch(bridge._sessions.get(bridge._webview), 'pi');
    other.model = 'other';
    await service.createSessionFromTemplate();
    assert.equal(bridge.getActiveProvider(), provider);
    assert.equal(bridge.getSelectedModel(), 'model-' + provider);
    assert.equal(other.model, 'other');
    assert.equal(other.provider, 'pi');
    assert.equal(opened[0][0], 'Demo');
    assert.equal(opened[0][1]?.provider, provider);
  });
}
