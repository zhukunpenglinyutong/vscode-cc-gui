import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadHost } from './test/load-host.mjs';
import { mockVscode } from './test/bridge-fixture.mjs';

test('preview commands hide Codex templates and cannot overwrite them with a same-named Claude template', async t => {
  const old = { name: 'Legacy', provider: 'codex', model: 'old' };
  const stored = [old];
  const commands = new Map(), choices = [], notices = [], updates = [];
  const vscode = mockVscode(process.cwd());
  const subscribe = () => ({ dispose() {} });
  vscode.commands.registerCommand = (name, callback) => { commands.set(name, callback); return subscribe(); };
  vscode.languages = { registerCodeActionsProvider: subscribe, registerCodeLensProvider: subscribe };
  vscode.EventEmitter = class { event = subscribe; fire() {} dispose() {} };
  vscode.CodeActionKind = { QuickFix: 'quickfix' };
  vscode.env = { language: 'en' };
  Object.assign(vscode.window, {
    registerWebviewViewProvider: subscribe,
    showWarningMessage: () => 'Overwrite',
    showInformationMessage: message => notices.push(message),
    showQuickPick: async items => { choices.push(items.map(item => item.label)); },
    showInputBox: async () => 'Legacy',
  });
  const subscriptions = [];
  t.after(() => subscriptions.reverse().forEach(service => service.dispose?.()));
  const globalState = {
    get: (key, fallback) => key === 'ccg.session_templates' ? stored : fallback,
    update: async (...args) => updates.push(args),
  };
  loadHost('src/extension.ts', vscode).activate({ extensionPath: process.cwd(), globalState, subscriptions });
  await commands.get('ccGui.createSessionFromTemplate')();
  assert.deepEqual(choices, []);
  stored.push({ name: 'Allowed', provider: 'claude', model: 'sonnet' });
  await commands.get('ccGui.createSessionFromTemplate')();
  assert.deepEqual(choices, [['Allowed']]);
  vscode.window.showQuickPick = async () => ({ template: old });
  await commands.get('ccGui.createSessionFromTemplate')();
  await commands.get('ccGui.saveSessionTemplate')();
  assert.deepEqual(updates, []);
  assert.equal(notices.some(text => text.includes('Created session') || text.includes('saved:')), false);
});

test('a delayed overwrite confirmation cannot erase templates added from another window', async () => {
  const stored = [{ name: 'Example', provider: 'claude' }];
  const updates = [];
  const globalState = { get: () => structuredClone(stored), update: async (...args) => updates.push(args) };
  const { SessionTemplateService } = loadHost('src/sessionTemplate.ts', { window: {
    showInputBox: async () => 'Example',
    showWarningMessage(_message, options) {
      if (options?.modal) stored.push({ name: 'Other', provider: 'codex' });
      return 'Overwrite';
    },
    showInformationMessage() {},
  } });
  const bridge = {
    getActiveProvider: () => 'claude', getSelectedModel: () => 'opus', getPermissionMode: () => 'default',
    getReasoningEffort: () => 'low', getEffectiveWorkingDirectory: () => process.cwd(),
  };
  await new SessionTemplateService({ globalState }, bridge, {}, true).saveCurrentSessionAsTemplate();
  assert.equal(updates.length, 0);
});
