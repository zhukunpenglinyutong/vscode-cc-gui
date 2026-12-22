import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

function skillFixture(t) {
  const { bridge, vscode, root } = activatePreview(t);
  vscode.workspace.isTrusted = true;
  const parent = join(root, 'P');
  const child = join(parent, 'child');
  mkdirSync(child);
  const skill = (dir, name, contents) => {
    const folder = join(dir, '.claude', 'skills', name);
    mkdirSync(folder, { recursive: true });
    const file = join(folder, 'SKILL.md');
    writeFileSync(file, contents);
    return file;
  };
  const sent = [];
  bridge._daemons.write = (_owner, packet) => { sent.push(packet.params.text); return false; };
  const page = openPage(bridge, { provider: 'claude', cwd: child });
  const menu = () => JSON.parse(page.messages.findLast(m => m.type === 'update_slash_commands').content);
  return { parent, child, skill, sent, page, menu, vscode, bridge };
}

test('Claude sends the visible parent skill when a same-name child is hidden or filtered', async t => {
  const { parent, child, skill, sent, page, menu, vscode } = skillFixture(t);
  const names = ['demo', 'hidden', 'filtered', 'block', 'linked'];
  for (const name of names) skill(parent, name, 'parent-' + name);
  skill(child, 'demo', '---\nuserInvocable: false\n---\nchild');
  skill(child, 'hidden', '---\nuser-invocable: false\n---\nchild');
  skill(child, 'filtered', '---\nallowed-tools: [file:**/*.md]\n---\nchild');
  skill(child, 'block', '---\nallowedTools:\n  - "file:**/*.md"\n---\nchild');
  const linked = skill(join(parent, '..', 'Q'), 'linked', 'unrelated');
  symlinkSync(join(linked, '..'), join(child, '.claude/skills/linked'), 'junction');
  vscode.window.activeTextEditor = { document: { uri: { scheme: 'file', fsPath: join(child, 'file.ts') } } };
  await page.reload();
  for (const name of names) {
    assert.equal(menu().find(row => row.name === '/' + name).description, 'parent-' + name);
    await page.send('send_message', { text: '/' + name });
  }
  assert.deepEqual(sent, names.map(name => 'parent-' + name));
});

test('Claude resolves frontmatter names and keeps slash commands and built-ins ahead of skills', async t => {
  const { parent, child, skill, sent, page, menu, bridge } = skillFixture(t);
  skill(parent, 'demo', 'parent');
  skill(child, 'custom', '---\nname: demo\ndescription: child\n---\nrun $ARGUMENTS');
  skill(child, 'ambiguous', '---\nname: demo extra\n---\nnot an argument');
  skill(child, 'review', 'hidden by built-in');
  skill(child, 'regular', 'hidden by command');
  mkdirSync(join(parent, '.claude', 'commands'));
  writeFileSync(join(parent, '.claude/commands/regular.md'), 'normal command');
  await page.reload();
  assert.deepEqual(menu().filter(row => row.name === '/demo'),
    [{ name: '/demo', description: 'child', source: 'local' }]);
  assert.ok(!menu().some(row => row.name === '/demo extra'));
  assert.equal(menu().find(row => row.name === '/regular').description, 'normal command');
  const other = openPage(bridge, { provider: 'claude', cwd: parent });
  await other.reload();
  await other.send('send_message', { text: '/demo' });
  for (const text of ['/demo example', '/regular', '/review', '/unknown']) await page.send('send_message', { text });
  assert.deepEqual(sent, ['parent', 'run example', '/regular', '/review', '/unknown']);
});

test('Claude refuses changed skill sources until the refreshed menu is reviewed', async t => {
  const { parent, child, skill, sent, page, menu, bridge } = skillFixture(t);
  skill(parent, 'demo', 'parent');
  const selected = skill(child, 'demo', 'child');
  await page.reload();
  for (const edit of [() => writeFileSync(selected, 'modified'), () => rmSync(selected)]) {
    edit();
    const before = page.messages.length;
    assert.equal(await page.send('send_message', { text: '/demo' }), false);
    const responses = page.messages.slice(before);
    assert.deepEqual(responses.filter(m => m.type === 'bridge_result').map(m => m.code), ['claude_skill_changed']);
    assert.ok(!responses.some(m => m.name === 'addToast'));
    assert.deepEqual(sent, []);
    assert.deepEqual(page.active(), []);
    assert.equal(bridge._reqIdToUserInputAsTyped.size, 0);
  }
  assert.equal(menu().find(row => row.name === '/demo').description, 'parent');
  await page.send('send_message', { text: '/demo' });
  assert.deepEqual(sent, ['parent']);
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
