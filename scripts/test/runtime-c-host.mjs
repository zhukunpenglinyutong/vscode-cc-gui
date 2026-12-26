import assert from 'node:assert/strict';
import * as childProcess from 'node:child_process';
import { readFileSync, realpathSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { compileFunction } from 'node:vm';
import { mockVscode } from './bridge-fixture.mjs';
import { loadHost } from './load-host.mjs';
import { sessionProfile } from './session-profile.mjs';

function loadExtension(vscode, transport, packaged, extensionPath) {
  const overrides = { child_process: transport, 'node:child_process': transport };
  if (!packaged) return loadHost('src/extension.ts', vscode, overrides);
  const filename = join(extensionPath, 'dist', 'extension.js');
  const execute = compileFunction(readFileSync(filename, 'utf8'),
    ['module', 'exports', 'require', '__filename', '__dirname'], { filename });
  const require = createRequire(filename);
  const module = { exports: {} };
  execute(module, module.exports, id => {
    if (id === 'vscode') return vscode;
    return Object.hasOwn(overrides, id) ? overrides[id] : require(id);
  }, filename, dirname(filename));
  return module.exports;
}

export async function waitFor(label, condition) {
  const deadline = Date.now() + 12000;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail('Timeout waiting for ' + label);
    await delay(25);
  }
}

function replaceEnv(source) {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, source);
}

export function activatePreview(t, packaged, legacy = false, installCli) {
  const extensionPath = realpathSync(packaged || fileURLToPath(new URL('../../', import.meta.url)));
  const { root, env } = sessionProfile({ preview: true, legacy });
  const cwd = join(root, 'P');
  if (installCli) Object.assign(env, installCli(env.HOME, cwd, legacy));
  const previous = { ...process.env };
  const subscriptions = [], children = [], closed = new Set();
  const allowedCwds = new Set([cwd]);
  t.after(async () => {
    try {
      for (const entry of subscriptions.reverse()) entry.dispose?.();
      await waitFor('all preview daemon processes to close', () => closed.size === children.length);
    } finally {
      for (const child of children) if (!closed.has(child)) child.kill('SIGKILL');
      replaceEnv(previous);
      rmSync(root, { recursive: true, force: true });
    }
  });
  replaceEnv(env);
  for (const dir of [cwd, homedir(), tmpdir(), env.CODEX_HOME, env.CLAUDE_CONFIG_DIR]) {
    assert.ok(realpathSync(dir).startsWith(root + sep));
  }

  const transport = { ...childProcess, spawn(node, args, options) {
    assert.equal(realpathSync(node), realpathSync(process.execPath));
    const bridgeDir = join(extensionPath, 'ai-bridge');
    const manager = installCli && args[0] === join(bridgeDir, 'channel-manager.js');
    const probe = installCli && args[0] === join(bridgeDir, 'services/gemini/quota-probe.js');
    if (manager && args[1] === 'zcode' && args[2] === 'getSessionMessages') assert.equal(options.cwd, bridgeDir);
    else if (manager) assert.ok(['send','cancel','getPlanUsage','listModels','loadSession','listSessions'].includes(args[2]));
    else if (!probe) assert.deepEqual(args, [join(bridgeDir, 'daemon.js')]);
    if (!manager || options.cwd !== bridgeDir) {
      assert.ok(allowedCwds.has(options.cwd) && realpathSync(options.cwd).startsWith(root + sep));
    }
    if (installCli) assert.equal(options.env.CCGUI_OFFLINE, '1');
    for (const key of ['HOME', 'USERPROFILE', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'TMPDIR']) {
      assert.equal(options.env[key], env[key]);
    }
    if (!probe && (!manager || args[2] === 'send')) {
      assert.ok(realpathSync(options.env.CLAUDE_PERMISSION_DIR).startsWith(root + sep));
    }
    assert.equal(options.env.__AI_BRIDGE_ENV_PROBED, '1');
    const child = childProcess.spawn(node, args, options);
    children.push(child);
    child.once('close', () => closed.add(child));
    return child;
  } };
  const vscode = mockVscode(cwd);
  const subscribe = () => ({ dispose() {} });
  vscode.Uri = { joinPath: (base, ...parts) => ({ fsPath: join(base.fsPath, ...parts) }) };
  vscode.ViewColumn = { Active: 1 };
  vscode.ColorThemeKind = { Dark: 2, HighContrast: 3 };
  vscode.window.activeColorTheme = { kind: 2 };
  vscode.workspace.isTrusted = false;
  vscode.workspace.getConfiguration = () => ({
    get: (key, fallback) => key === 'nodePath' ? process.execPath : fallback,
    inspect: () => ({}),
  });
  vscode.env = { language: 'en' };
  vscode.languages = { registerCodeActionsProvider: subscribe, registerCodeLensProvider: subscribe };
  vscode.EventEmitter = class { event = subscribe; fire() {} dispose() {} };
  vscode.CodeActionKind = { QuickFix: 'quickfix' };
  const commands = new Map(), providers = new Map(), serializers = new Map();
  vscode.window.registerWebviewPanelSerializer = (id, serializer) => { serializers.set(id, serializer); return subscribe(); };
  vscode.commands.registerCommand = (id, action) => { commands.set(id, action); return subscribe(); };
  vscode.window.registerWebviewViewProvider = (id, provider) => { providers.set(id, provider); return subscribe(); };
  const state = new Map([['ccg.permission_dialog_timeout_seconds', 60]]);
  const globalState = { get: (key, fallback) => state.get(key) ?? fallback,
    update: async (key, value) => state.set(key, value) };
  loadExtension(vscode, transport, packaged, extensionPath).activate({
    extensionPath, extensionUri: { fsPath: extensionPath }, subscriptions, globalState,
  });
  const bridge = subscriptions.find(service => service.handleWebviewMessage);
  assert.ok(bridge);
  return { bridge, children, vscode, root, env, allowedCwds, commands, providers, serializers };
}

export function openPage(bridge, template) {
  const messages = [];
  let epoch = 0, seq = 0;
  const raw = { postMessage: data => messages.push(data) };
  bridge.registerWebview(raw, template);
  bridge.setWebview(raw);
  const binding = () => bridge._sessions.get(raw);
  const dialogs = () => messages.filter(msg => msg.name === 'showPermissionDialog')
    .map(msg => JSON.parse(msg.args[0]));
  const send = async (event, payload = {}, from = epoch) => {
    const requestId = String(++seq);
    await bridge.handleWebviewMessage({
      type: 'bridge', epoch: from, requestId, payload: event + ':' + (typeof payload === 'string' ? payload : JSON.stringify(payload)),
      turnId: messages.findLast(msg => msg.type === 'turn_changed')?.turnId,
      revision: messages.findLast(msg => msg.type === 'binding_changed')?.revision,
    }, raw);
    return messages.find(msg => msg.type === 'bridge_result' && msg.requestId === requestId)?.success;
  };
  const reload = async () => {
    await bridge.handleWebviewMessage({ type: 'page_open', epoch: ++epoch }, raw);
    await send('frontend_ready');
  };
  const active = () => bridge._sessions.ids(binding(), true);
  const chat = (text, model, data) => send('send_message_with_attachments', {
    text, model, attachments: [{ fileName: 'file.png', mediaType: 'image/png', data }],
  });
  return { send, chat, reload, active, binding, dialogs, messages };
}
