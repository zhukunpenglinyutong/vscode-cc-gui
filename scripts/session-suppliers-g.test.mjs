import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

async function fixture(t, provider = 'claude') {
  const { bridge, vscode, env, root } = activatePreview(t, process.env.CCGUI_PACKAGED);
  bridge.context.storageUri = { fsPath: join(root, 'storage') };
  const shared = join(env.HOME, '.codemoss/config.json');
  const state = () => [shared, join(env.CODEX_HOME, 'config.toml'), join(env.CLAUDE_CONFIG_DIR, 'settings.json')]
    .map(file => readFileSync(file, 'utf8'));
  const before = state();
  const page = async () => {
    const instance = openPage(bridge, { provider });
    await instance.reload();
    return instance;
  };
  const change = action => {
    const data = JSON.parse(readFileSync(shared, 'utf8'));
    action(data[provider]);
    writeFileSync(shared, JSON.stringify(data));
  };
  vscode.workspace.isTrusted = true;
  return { page, change, bridge, vscode, env, shared, unchanged: () => assert.ok(state().every((s,i) => s === before[i])) };
}

async function menu(page, selection) {
  const requestId = randomUUID();
  const provider = page.binding().provider;
  const ok = await page.send(selection ? 'set_session_supplier' : 'get_session_suppliers',
    { ...selection, provider, requestId });
  const result = page.messages.findLast(msg => msg.name === 'onSessionSuppliers');
  assert.ok(result);
  assert.doesNotMatch(result.args[0], /demo-only|AUTH_TOKEN|example\.invalid|OPENAI_API_KEY|settingsConfig|authJson/);
  const snapshot = JSON.parse(result.args[0]);
  assert.equal(snapshot.requestId, requestId);
  assert.equal(!snapshot.error, ok);
  return snapshot;
}

function choose(snapshot, supplierId = 'demo') {
  return { sessionId: snapshot.sessionId, bindingToken: snapshot.bindingToken, supplierId };
}

function settingsFor(page) {
  return async (action, fields = {}) => {
    const requestId = randomUUID();
    await page.send('provider_settings', { engine:page.binding().provider, action, requestId, ...fields });
    return page.messages.find(msg => msg.type === 'provider_settings_result' && msg.requestId === requestId);
  };
}

for (const provider of ['claude', 'codex']) {
  test(provider + ' routes the first message after a confirmed global switch before any menu refresh', async t => {
    const { page, vscode } = await fixture(t, provider);
    const idle = await page(), settings = await page(), pinned = await page(), running = await page();
    const before = await menu(idle);
    const pin = await menu(pinned);
    assert.equal((await menu(pinned, choose(pin, pin.supplierId))).supplierId, before.supplierId);
    assert.ok(await running.send('send_message', { text:'hold' }));
    await waitFor('active turn', () => JSON.stringify(running.messages).includes('等待停止'));
    const request = settingsFor(settings);
    const refreshes = panel => panel.messages.filter(msg => msg.type === 'session-suppliers-refresh');
    const { revision } = await request('read');
    vscode.window.showWarningMessage = async () => undefined;
    assert.equal((await request('switch', { revision, id:'demo' })).status, 'cancelled');
    assert.equal(idle.binding().supplierId, before.supplierId);
    assert.deepEqual(refreshes(idle), []);
    vscode.window.showWarningMessage = async (_, __, ok) => ok;
    assert.equal((await request('switch', { revision, id:'demo' })).status, 'success');
    assert.deepEqual(refreshes(idle), [{ type:'session-suppliers-refresh', detail:'global-provider', epoch:1 }]);
    assert.deepEqual(refreshes(pinned), []);
    assert.deepEqual(refreshes(running), []);
    assert.equal(running.binding().supplierId, before.supplierId);
    assert.equal(running.binding().activeSupplier?.supplierId, before.supplierId);
    assert.equal(pinned.binding().supplierId, pin.supplierId);
    assert.ok(await idle.send('send_message', { text:'route' }));
    await waitFor('first response without refocusing the page', () => !idle.active().length);
    assert.equal(idle.binding().activeSupplier?.supplierId, 'demo');
    assert.match(JSON.parse(idle.messages.findLast(m => m.name === 'updateMessages').args[0]).at(-1).content, /Demo/);
    assert.ok(await running.send('interrupt_session'));
    await waitFor('running turn end', () => !running.active().length);
  });

  test(provider + ' an idle new chat follows a confirmed default change but a manual selection stays pinned', async t => {
    const { page, change, vscode } = await fixture(t, provider);
    change(section => { section.providers.other = { ...section.providers.demo, id:'other', name:'Other' }; });
    const p = await page(), pinned = await page();
    const original = await menu(p);
    assert.equal((await menu(pinned, choose(await menu(pinned), 'other'))).supplierId, 'other');
    const settings = settingsFor(p);
    const { revision } = await settings('read');
    vscode.window.showWarningMessage = async () => undefined;
    assert.equal((await settings('switch', { id:'demo', revision })).status, 'cancelled');
    assert.equal((await menu(p)).supplierId, original.supplierId);
    vscode.window.showWarningMessage = async (_, __, ok) => ok;
    assert.equal((await settings('switch', { id:'demo', revision })).status, 'success');
    assert.equal((await menu(p)).supplierId, 'demo');
    assert.equal((await menu(pinned)).supplierId, 'other');
    assert.ok((await menu(p, choose(original, 'other'))).error);
    assert.ok(await p.send('send_message', {text:'route'}));
    await waitFor('first message after global switch', () => !p.active().length);
    assert.match(JSON.parse(p.messages.findLast(m => m.name === 'updateMessages').args[0]).at(-1).content, /Demo/);
    change(section => { section.current = 'other'; });
    assert.equal((await menu(p)).supplierId, 'demo');
  });

  test(provider + ' requires a current binding token, session, owner, authorization and unchanged catalog', async t => {
    const { page, change, unchanged, vscode } = await fixture(t, provider);
    const p = await page(), q = await page();
    const initial = await menu(p);
    const id = initial.supplierId;
    assert.equal(id, provider === 'claude' ? '__cli_login__' : '__codex_cli_login__');
    assert.equal(initial.sessionId, null);
    assert.ok((await menu(q, choose(initial))).error);
    assert.ok((await menu(p, { ...choose(initial), sessionId: 'wrong' })).error);
    await p.reload();
    assert.ok((await menu(p, choose(initial))).error);
    const next = await menu(p);
    assert.equal((await menu(p, choose(next))).supplierId, 'demo');
    assert.ok((await menu(p, choose(next, id))).error);
    await p.reload();
    assert.equal((await menu(p)).supplierId, 'demo');
    assert.equal((await menu(q)).supplierId, id);
    const pending = await menu(q);
    unchanged();
    change(section => { section.providers.demo.name = 'Replaced'; });
    assert.ok((await menu(q, choose(pending))).error);
    assert.equal((await menu(q)).supplierId, id);
    vscode.workspace.isTrusted = false;
    assert.ok((await menu(q, choose(await menu(q)))).error);
  });

  test(provider + ' freezes the active turn, routes the next via the selected child and rejects a deleted binding', async t => {
    const { page, change, unchanged } = await fixture(t, provider);
    const p = await page();
    const first = await menu(p);
    const send = text => p.send('send_message', { text, supplierId: 'forged' });
    assert.ok(await send('hold'));
    await waitFor('partial response', () => JSON.stringify(p.messages).includes('等待停止'));
    const active = await menu(p);
    assert.ok(active.sessionId);
    assert.ok((await menu(p, choose(first))).error);
    const next = await menu(p, choose(active));
    assert.equal(next.supplierId, 'demo');
    assert.equal(next.activeSupplierId, first.supplierId);
    assert.equal(next.busy, true);
    assert.ok(await p.send('interrupt_session'));
    await waitFor('first end', () => !p.active().length);
    assert.ok(await send('route'));
    await waitFor('routed reply', () => !p.active().length);
    const reply = () => JSON.parse(p.messages.findLast(msg => msg.name === 'updateMessages').args[0]).at(-1).content;
    assert.match(reply(), /Demo/);
    const selected = await menu(p);
    assert.equal(selected.activeSupplierId, 'demo');
    assert.equal(selected.sessionId, active.sessionId);
    assert.equal((await menu(p, choose(selected, first.supplierId))).supplierId, first.supplierId);
    assert.ok(await send('native'));
    await waitFor('native reply', () => !p.active().length);
    assert.doesNotMatch(reply(), /Demo/);
    assert.equal((await menu(p, choose(await menu(p)))).supplierId, 'demo');
    unchanged();
    change(section => { delete section.providers.demo; });
    assert.equal(await send('blocked'), false);
    assert.equal(p.active().length, 0);
    assert.equal((await menu(p)).supplierId, 'demo');
    assert.ok(p.messages.some(m => m.name === 'addToast' && /supplier/i.test(m.args[0])));
  });
}

test('verified history restores only the saved ID and keeps a damaged binding unavailable', async t => {
  const { page, change } = await fixture(t);
  const p = await page();
  const load = async id => p.send('load_session', { provider:'claude', sessionId:id, transitionToken:randomUUID() });
  assert.ok(await load('demo-target'));
  assert.equal((await menu(p, choose(await menu(p)))).supplierId, 'demo');
  assert.ok(await load('demo-reference'));
  assert.equal((await menu(p)).supplierId, '__cli_login__');
  change(section => { delete section.providers.demo; });
  assert.ok(await load('demo-target'));
  assert.equal((await menu(p)).supplierId, 'demo');
  assert.equal(await p.send('send_message', { text:'blocked' }), false);
});

test('local Claude settings expose the full picker list, not credentials or a previous catalog', async t => {
  const { page, change, env } = await fixture(t);
  change(section => { section.current = '__local_settings_json__'; });
  const settings = join(env.CLAUDE_CONFIG_DIR, 'settings.json');
  const options = ['deepseek-v4-flash','doubao-seed-code','deepseek-v4-pro'].map(model =>
    ({ model:model + '[1m]', label:model, token:'demo-only' }));
  writeFileSync(settings, JSON.stringify({ env:{ ANTHROPIC_AUTH_TOKEN:'demo-only' },
    model:'doubao-seed-code', modelPicker:{ replaceBuiltInOptions:true, options } }));
  const p = await page();
  const selected = await menu(p);
  assert.equal(selected.supplierId, '__local_settings_json__');
  assert.equal(selected.modelCatalog.defaultModel, 'doubao-seed-code');
  assert.deepEqual(selected.modelCatalog.models.map(model => model.id),
    ['deepseek-v4-flash','doubao-seed-code','deepseek-v4-pro']);
  writeFileSync(settings, '{');
  assert.ok((await menu(p)).error);
  assert.equal(readFileSync(settings, 'utf8'), '{');
});

test('Claude picker uses the trusted global config root and only projects model metadata', async t => {
  const { page, change, vscode, bridge } = await fixture(t);
  const directory = bridge._workspacePath;
  writeFileSync(join(directory,'settings.json'), JSON.stringify({
    env:{ANTHROPIC_DEFAULT_HAIKU_MODEL:'local-haiku', CLAUDE_CODE_MODEL_CAPABILITIES:'vendor=-effort', ANTHROPIC_AUTH_TOKEN:'demo-only'},
    modelPicker:{replaceBuiltInOptions:true, options:[{model:'vendor'}, {model:'vendor[1m]'}]},
  }));
  const settings = vscode.workspace.getConfiguration();
  vscode.workspace.getConfiguration = () => ({ ...settings, inspect:key => key === 'claudeConfigDir'
    ? {globalValue:directory,workspaceValue:'untrusted'} : {} });
  const p = await page();
  const selected = await menu(p);
  assert.deepEqual(selected.modelMappingEnv,{ANTHROPIC_DEFAULT_HAIKU_MODEL:'local-haiku', CLAUDE_CODE_MODEL_CAPABILITIES:'vendor=-effort'});
  assert.deepEqual(selected.modelCatalog.models,[{id:'vendor',label:'vendor',supports1MContext:true}]);
  vscode.workspace.getConfiguration = () => settings;
  assert.ok((await menu(p,choose(selected))).error);
  change(section => { section.providers.demo.settingsConfig.env.PATH = 'redirect'; });
  const blocked = await menu(p);
  assert.equal(blocked.suppliers.find(row => row.id === 'demo').available,false);
  assert.ok((await menu(p,choose(blocked))).error);
});

test('Codex refuses unauthorized local auth, MCP, invalid TOML and inherited keys', async t => {
  const { page, change } = await fixture(t,'codex');
  const p = await page();
  change(section => {
    section.localConfigAuthorized = false;
    for (const [id,configToml] of Object.entries({
      mcp:'[mcp_servers.external]', invalid:'[missing', inherited:'[__proto__]\nunsafe=true',
      orphan:'model="example"\n[model_providers.relay]\nbase_url="https://relay.invalid"',
      empty:'   ',
    })) section.providers[id] = { ...section.providers.demo, configToml };
  });
  const snapshot = await menu(p);
  assert.deepEqual(snapshot.suppliers.filter(row => row.available).map(row => row.id), ['demo']);
  assert.equal(await p.send('send_message',{text:'blocked'}),false);
  assert.equal((await menu(p,choose(snapshot))).supplierId,'demo');
  assert.ok(await p.send('get_codex_subscription_quota','1'));
  const quota = p.messages.findLast(m => m.name === 'updateCodexSubscriptionQuota');
  assert.notEqual(JSON.parse(quota.args[0]).status,'ok');
});

test('native-only Codex works without a shared profile and picks up the first authorized supplier', async t => {
  const { page, shared } = await fixture(t,'codex');
  const original = readFileSync(shared);
  unlinkSync(shared);
  const p = await page();
  const initial = await menu(p);
  assert.equal(initial.suppliers.some(row => row.available), false);
  assert.ok(await p.send('codex_native_list_models', {requestId:'models'}));
  const models = p.messages.findLast(msg => msg.name === 'onCodexNativeData');
  assert.ok(JSON.parse(models.args[0]).data.length);
  assert.ok(await p.send('send_message',{text:'offline'}));
  await waitFor('native send', () => !p.active().length);
  writeFileSync(shared,original,{flag:'wx'});
  assert.equal((await menu(p)).supplierId,'__codex_cli_login__');
});

test('Claude missing current uses the first configured provider without changing the file', async t => {
  const { page, change, shared } = await fixture(t);
  change(section => { delete section.current; });
  const before = readFileSync(shared);
  const p = await page();
  assert.equal((await menu(p)).supplierId,'demo');
  assert.ok(await p.send('send_message',{text:'offline'}));
  await waitFor('managed send', () => !p.active().length);
  assert.ok(before.equals(readFileSync(shared)));
  assert.match(JSON.parse(p.messages.findLast(msg => msg.name === 'updateMessages').args[0]).at(-1).content,/Demo/);
});

for (const provider of ['claude','codex']) {
  test(provider + ' rejects an old menu after a native login file replacement', async t => {
    const { page, env } = await fixture(t,provider);
    const p = await page();
    const first = await menu(p);
    const selected = await menu(p,choose(first));
    const file = provider === 'codex' ? join(env.CODEX_HOME,'auth.json') : join(env.CLAUDE_CONFIG_DIR,'.credentials.json');
    writeFileSync(file,'{"changed":true}');
    assert.ok((await menu(p,choose(selected,first.supplierId))).error);
    assert.equal((await menu(p)).supplierId,'demo');
  });

  test(provider + ' rejects native file replacement between routing and dispatch', async t => {
    const { page, bridge, env } = await fixture(t,provider);
    const p = await page();
    await menu(p);
    const write = bridge._daemons.write.bind(bridge._daemons);
    let changed = false;
    bridge._daemons.write = (owner,packet,...rest) => {
      if (packet.method === provider + '.send' && !changed) {
        const file = provider === 'codex' ? join(env.CODEX_HOME,'auth.json') : join(env.CLAUDE_CONFIG_DIR,'settings.json');
        writeFileSync(file,'{"replaced":true}');
        changed = true;
      }
      return write(owner,packet,...rest);
    };
    assert.equal(await p.send('send_message',{text:'offline'}),false);
    assert.ok(changed);
    assert.equal(p.active().length,0);
    assert.equal(p.binding().sessionId,'');
    assert.doesNotMatch(JSON.stringify(p.messages), /离线回复|replaced/);
  });
}

test('active Codex #2099 binds native routing and credentials through menu and dispatch', async t => {
  const { page, env, bridge, change } = await fixture(t, 'codex');
  change(section => {
    section.current = 'demo';
    section.providers.demo.configToml = 'model_provider="relay"';
    section.providers.demo.authJson = '';
  });
  const toml = join(env.CODEX_HOME, 'config.toml');
  const auth = join(env.CODEX_HOME, 'auth.json');
  writeFileSync(toml, 'model_provider="relay"\n[model_providers.relay]\nbase_url="https://relay.example.invalid"');
  const p = await page();
  const original = await menu(p);
  assert.equal(original.suppliers.find(row => row.id === 'demo').available, true);
  assert.ok(await p.send('send_message', { text: 'offline' }));
  await waitFor('native fallback', () => !p.active().length);
  const pending = await menu(p);
  writeFileSync(auth, '{"changed":true}');
  assert.ok((await menu(p, choose(pending))).error);
  assert.equal((await menu(p, choose(await menu(p)))).supplierId, 'demo');
  const write = bridge._daemons.write.bind(bridge._daemons);
  let changed = false;
  bridge._daemons.write = (owner, packet, ...rest) => {
    if (packet.method === 'codex.send' && !changed) {
      writeFileSync(toml, 'model_provider="other"');
      changed = true;
    }
    return write(owner, packet, ...rest);
  };
  assert.equal(await p.send('send_message', { text:'blocked' }), false);
  assert.ok(changed);
  assert.equal((await menu(p)).suppliers.find(row => row.id === 'demo').available, false);
});

test('Codex native fallback never authorizes a managed fragment to select a shell secret', async t => {
  const { page, env, change } = await fixture(t, 'codex');
  const route = 'model_provider="relay"\n[model_providers.relay]\nenv_key="CUSTOM_SECRET"';
  writeFileSync(join(env.CODEX_HOME, 'config.toml'), route);
  change(section => {
    section.current = 'demo';
    section.providers.demo.configToml = route;
    section.providers.demo.authJson = '';
  });
  const p = await page();
  assert.equal((await menu(p)).suppliers.find(row => row.id === 'demo').available, false);
  assert.equal(await p.send('send_message', { text: 'blocked' }), false);
  change(section => { section.providers.demo.configToml = 'model_provider="relay"'; });
  assert.equal((await menu(p)).suppliers.find(row => row.id === 'demo').available, false);
});

test('thinking follows the acknowledged Claude session only and never overwrites the supplier', async t => {
  const { page, unchanged } = await fixture(t);
  const a = await page(), b = await page();
  const first = await menu(a);
  assert.equal(typeof first.thinkingEnabled, 'boolean');
  const toggle = { ...choose(first, first.supplierId), thinkingEnabled: !first.thinkingEnabled };
  assert.ok((await menu(a, { ...toggle, supplierId: 'demo' })).error);
  assert.ok((await menu(b, toggle)).error);
  assert.equal((await menu(a, toggle)).thinkingEnabled, !first.thinkingEnabled);
  assert.ok((await menu(a, toggle)).error);
  assert.equal((await menu(b)).thinkingEnabled, first.thinkingEnabled);
  const current = await menu(a);
  assert.equal(current.thinkingEnabled, !first.thinkingEnabled);
  assert.equal(current.supplierId, first.supplierId);
  unchanged();
});

test('Codex rejects Claude thinking changes without altering model effort or supplier', async t => {
  const { page, unchanged } = await fixture(t, 'codex');
  const a = await page();
  const first = await menu(a);
  const effort = a.binding().effort;
  assert.ok((await menu(a, { ...choose(first, first.supplierId), thinkingEnabled: false })).error);
  assert.equal(a.binding().effort, effort);
  assert.equal((await menu(a)).supplierId, first.supplierId);
  unchanged();
});
