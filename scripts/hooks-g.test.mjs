import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { loadHost } from './test/load-host.mjs';

const read = file => fs.readFileSync(file, 'utf8');
const write = (file, text) => {
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
};
const command = command => ({ type: 'command', command });
const groups = [{ matcher: 'Bash', custom: null, hooks: [command('fixture-one'), command('fixture-two')] },
  command('bare'), { hooks: [{ type: 'prompt', prompt: 'fixture' }] }];
const before = '{\r\n  "unknown": "\\u0061", "env":{"token":"fixture-secret"}, "hooks": '
  + JSON.stringify({ PreToolUse: groups }) + ', "other":null\r\n}\r\n';

function fixture(t, overrides = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'hooks-g-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = name => join(root, name);
  const project = dir('P');
  const claude = write(dir('P/.claude/settings.json'), before);
  const global = write(dir('user/claude/settings.json'), '{"hooks":{}}');
  const config = write(dir('user/codex/config.toml'), '# keep\nmodel = "manual"\n');
  const json = write(dir('P/.codex/hooks.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [command('fixture-3')] }] } }));
  const storage = dir('storage');
  const workspace = { isTrusted: true, textDocuments: [], workspaceFolders: [{ uri: { scheme: 'file', fsPath: project } }],
    getConfiguration: () => ({ inspect: () => ({globalValue: dirname(global)}) }) };
  const window = { showWarningMessage: async (text, opts, yes) => yes };
  const environment = { CODEX_HOME: dir('alias') };
  fs.symlinkSync(dirname(config), environment.CODEX_HOME, process.platform === 'win32' ? 'junction' : 'dir');
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = environment.CODEX_HOME;
  t.after(() => {
    if (previous === undefined) delete process.env.CODEX_HOME;
    else process.env.CODEX_HOME = previous;
  });
  const { HooksHandler } = loadHost('src/bridge/handlers/HooksHandler.ts', { workspace, window }, overrides);
  const host = new HooksHandler({ globalStorageUri: { fsPath: storage } });
  const results = [];
  const webview = { postMessage: msg => { results.push(msg); return Promise.resolve(true); } };
  const binding = { workspace: project, cwd: project, page: { view: webview, bindingGeneration: 1 } };
  let sequence = 0;
  async function send(event, data = {}) {
    const requestId = 'test-' + ++sequence;
    await host.handle({ webview, event, confirmed: true, content: JSON.stringify({ requestId, ...data }) }, binding);
    return results.find(msg => msg.name === 'onHookResult' && msg.args[0].requestId === requestId)?.args[0];
  }
  const catalog = () => send('get_hooks');
  const open = location => send('get_hook_source', {location});
  const save = (editor, content) => send('save_hook_source', {location: editor.location, expectedRevision: editor.revision, content});
  const restore = editor => send('restore_hook_source', {
    location: editor.location, expectedRevision: editor.revision, backupPath: editor.backupPath,
  });
  const toggle = item => send('toggle_hook', { provider: item.provider, scope: item.scope, event: item.event,
    matcher: item.matcher, format: item.format, location: item.rawLocation, expectedRevision: item.revision,
    enabled: !item.enabled, confirmSharedChange: true, nativeStateRevision: item.nativeStateRevision,
    managedKey: item.managedKey, sourceId: item.sourceId });
  return {root, claude, global, config, json, storage, workspace, window, binding, host, send, catalog, open, save, restore, toggle};
}

test('scoped Claude project toggles preserve mixed wrappers, scripts, ordering and unknown bytes', async t => {
  const f = fixture(t);
  const script = write(join(f.root, 'P/fixture-one'), 'script placeholder');
  const initial = await f.catalog();
  assert.ok(initial.sources.some(s => s.location === f.global));
  assert.ok(!JSON.stringify(initial).includes('fixture-secret'));
  const items = initial.items.filter(i => i.provider === 'claude');
  assert.equal(items.length, 4);
  for (const item of [...items, ...items.slice().reverse()]) {
    const target = (await f.catalog()).items.find(i => i.sourceId === item.sourceId);
    assert.equal((await f.toggle(target)).success, true);
    assert.equal((await f.catalog()).items.find(i => i.sourceId === item.sourceId).enabled, !target.enabled);
  }
  assert.deepEqual(JSON.parse(read(f.claude)), JSON.parse(before));
  assert.ok(read(f.claude).includes('"unknown": "\\u0061"'));
  assert.ok(read(f.claude).endsWith(', "other":null\r\n}\r\n'));
  assert.deepEqual(fs.readdirSync(dirname(f.claude)), ['settings.json']);
  assert.equal(read(script), 'script placeholder');
});

test('Codex user TOML and project JSON preferences use physical keys, never grant trust or touch declarations', async t => {
  const f = fixture(t);
  const original = read(f.config) + '[[hooks.PreToolUse]]\nmatcher="Bash"\nhooks = [{type="command",command="one"},{type="command",command="two"}]\n';
  write(f.config, original);
  const json = read(f.json);
  const catalog = await f.catalog();
  const native = catalog.items.filter(i => i.provider === 'codex');
  const keys = [f.config + ':pre_tool_use:0:0', f.config + ':pre_tool_use:0:1', f.json + ':stop:0:0'];
  assert.deepEqual(native.map(i => i.managedKey).sort(), keys.slice().sort());
  assert.ok(native.every(i => i.enabled && i.toggleSupported));
  const find = async key => (await f.catalog()).items.find(i => i.managedKey === key);
  for (const key of [keys[0], keys[2]]) {
    assert.equal((await f.toggle(await find(key))).success, true);
    assert.equal((await find(key)).enabled, false);
    assert.ok(read(f.config).includes('[hooks.state.' + JSON.stringify(key) + ']'));
  }
  assert.equal((await find(keys[1])).enabled, true);
  assert.equal((await f.toggle(await find(keys[2]))).success, true);
  assert.equal((await find(keys[2])).enabled, true);
  assert.equal((await find(keys[0])).enabled, false);
  assert.ok(read(f.config).startsWith(original));
  assert.ok(!read(f.config).includes('trust'));
  assert.equal(read(f.json), json);
});

test('Claude editor only receives hooks, commits with a private backup, restores against the matching revision', async t => {
  const f = fixture(t);
  const editor = await f.open(f.claude);
  assert.equal(editor.success, true);
  assert.equal(editor.content.includes('fixture-secret'), false);
  const edited = editor.content.replace('fixture-one', 'fixture-edited');
  const saved = await f.save(editor, edited);
  assert.equal(saved.success, true);
  assert.equal(read(f.claude), before.replace('fixture-one', 'fixture-edited'));
  assert.ok(saved.backupPath.startsWith(f.storage + '/hooks-v1/') || saved.backupPath.startsWith(f.storage + '\\hooks-v1\\'));
  assert.ok(!read(saved.backupPath).includes('fixture-secret'));
  if (process.platform !== 'win32') assert.equal(fs.statSync(saved.backupPath).mode & 0o777, 0o600);
  assert.equal((await f.restore({...saved, backupPath: f.global})).success, false);
  assert.equal((await f.restore(saved)).success, true);
  assert.equal(read(f.claude), before);
  assert.equal((await f.restore(saved)).success, false);
});

test('reject out-of-scope keys, duplicate JSON keys and forged targets before requesting confirmation', async t => {
  const f = fixture(t);
  let prompts = 0;
  f.window.showWarningMessage = async (_, __, yes) => { prompts++; return yes; };
  const editor = await f.open(f.claude);
  for (const data of ['{"hooks":{},"other":42}', '{"hooks":{},"hooks":{}}', '{"hooks":{"Stop":42}}', 'null', '{']) {
    assert.equal((await f.save(editor, data)).success, false);
  }
  for (const target of [join(f.root, 'user/claude/settings.local.json'), join(f.root, 'P/.claude/managed-settings.json'),
    join(f.root, 'P/.codemoss/hooks/run.sh'), join(f.root, 'P-other/.claude/settings.json')]) {
    write(target, before);
    assert.equal((await f.open(target)).success, false);
    assert.equal((await f.save({...editor, location: target}, '{"hooks":{}}')).success, false);
    assert.equal(read(target), before);
  }
  assert.equal(read(f.claude), before);
  assert.equal(prompts, 0);
});

test('read-only, linked, invalid, dirty and untrusted sources fail closed', async t => {
  const f = fixture(t);
  const item = (await f.catalog()).items.find(i => i.provider === 'claude');
  assert.equal((await f.toggle({...item, scope: 'GLOBAL'})).success, false);
  f.workspace.isTrusted = false;
  assert.equal((await f.catalog()).success, false);
  assert.equal((await f.toggle(item)).success, false);
  f.workspace.isTrusted = true;
  f.workspace.textDocuments.push({isDirty: true, uri: { scheme: 'file', fsPath: f.claude }});
  assert.equal((await f.toggle(item)).success, false);
  f.workspace.textDocuments.length = 0;
  fs.chmodSync(f.claude, 0o400);
  const readOnly = (await f.catalog()).items.find(i => i.provider === 'claude');
  assert.equal(readOnly.managedToggleSupported, false);
  assert.equal((await f.toggle(readOnly)).success, false);
  fs.chmodSync(f.claude, 0o600);
  fs.renameSync(f.claude, join(f.root, 'real.json'));
  fs.symlinkSync(join(f.root, 'real.json'), f.claude);
  const linked = (await f.catalog()).sources.find(s => s.location === f.claude);
  assert.equal(linked.readOnly, true);
  assert.equal((await f.open(f.claude)).success, false);
  assert.equal((await f.toggle(item)).success, false);
  assert.equal(read(f.claude), before);
  fs.unlinkSync(f.claude);
  write(f.claude, '{');
  assert.equal((await f.open(f.claude)).success, false);
  assert.equal(read(f.claude), '{');
  assert.equal(fs.existsSync(f.storage), false);
});

test('cancellation, stale confirmation, late page replacement and concurrent writes cannot authorize a save', async t => {
  const f = fixture(t);
  const editor = await f.open(f.claude);
  const save = () => f.save(editor, '{"hooks":{}}');
  f.window.showWarningMessage = async () => undefined;
  assert.equal((await save()).success, false);
  assert.equal(read(f.claude), before);
  let accept;
  f.window.showWarningMessage = (text, options, yes) => new Promise(resolve => { accept = () => resolve(yes); });
  const stale = save();
  await f.send('cancel_hook_operation', { requestId: 'test-3' });
  accept();
  assert.equal((await stale).success, false);
  const lost = save();
  const original = f.binding.page.view;
  f.binding.page.view = {};
  accept();
  assert.equal((await lost).success, false);
  f.binding.page.view = original;
  assert.equal(read(f.claude), before);
  const conflict = save();
  write(f.claude, before + ' ');
  accept();
  assert.equal((await conflict).errorCode, 'HOOK_REVISION_CONFLICT');
  assert.equal(read(f.claude), before + ' ');
  assert.equal(fs.existsSync(f.storage), false);
});

test('disabled records survive broken or missing sources and external restoration leaves exact bytes', async t => {
  const f = fixture(t);
  const item = (await f.catalog()).items.find(i => i.provider === 'claude');
  const disabled = async () => (await f.catalog()).items.find(i => i.sourceId === item.sourceId);
  assert.equal((await f.toggle(item)).success, true);
  fs.unlinkSync(f.claude);
  assert.equal((await disabled()).managedToggleSupported, false);
  write(f.claude, '{"hooks":[] }');
  assert.equal((await disabled()).managedToggleSupported, false);
  write(f.claude, before + ' ');
  assert.equal((await f.toggle(await disabled())).success, true);
  assert.equal((await disabled()).enabled, true);
  assert.equal(read(f.claude), before + ' ');
});

test('toggle rechecks both preference and native declaration revisions, including absent user configuration', async t => {
  const f = fixture(t);
  const item = async () => (await f.catalog()).items.find(i => i.rawLocation === f.json);
  fs.unlinkSync(f.config);
  const initial = await item();
  const external = write(f.config, 'model="concurrent"');
  assert.equal((await f.toggle(initial)).success, false);
  assert.equal(read(external), 'model="concurrent"');
  fs.unlinkSync(f.config);
  assert.equal((await f.toggle(await item())).success, true);
  const original = read(f.config);
  assert.match(original, /enabled = false/);
  const old = await item();
  write(f.json, read(f.json) + ' ');
  assert.equal((await f.toggle(old)).success, false);
  assert.equal(read(f.config), original);
});

test('native editor changes only declarations and cannot import credentials, trust or state', async t => {
  const f = fixture(t);
  const prefix = '# comment\nmodel = "manual"\n[hooks.state."some-key"]\nenabled = false # preserve\n';
  const declaration = '[[hooks.Stop]]\nhooks=[{type="command", command="fixture"}]';
  write(f.config, prefix + declaration + '\n');
  const editor = await f.open(f.config);
  assert.equal(editor.content, declaration);
  for (const draft of ['[hooks.state.some]\nenabled=true', 'model="malicious"', '[projects.example]\ntrust_level="trusted"',
    '[[hooks.Fake]]\nhooks=[]', '[__proto__]\nfixture=true']) {
    assert.equal((await f.save(editor, draft)).success, false);
    assert.equal(read(f.config), prefix + declaration + '\n');
  }
  assert.equal(Object.prototype.fixture, undefined);
  const saved = await f.save(editor, declaration.replace('fixture', 'updated'));
  assert.equal(saved.success, true);
  assert.ok(read(f.config).startsWith(prefix));
  assert.ok(read(f.config).includes('updated'));
  assert.equal((await f.restore(saved)).success, true);
  assert.ok(read(f.config).includes(declaration));
  assert.ok(read(f.config).startsWith(prefix));
});

test('failure after private state staging rolls back state and backup without reverting external content', async t => {
  let replacements = 0;
  const f = fixture(t, {fs: {...fs, renameSync(from, to) {
    fs.renameSync(from, to);
    if (++replacements === 2) write(f.claude, before + ' ');
  }}});
  const item = (await f.catalog()).items.find(i => i.provider === 'claude');
  assert.equal((await f.toggle(item)).success, false);
  assert.equal(replacements, 2);
  assert.equal(read(f.claude), before + ' ');
  assert.deepEqual(fs.readdirSync(f.storage, { recursive: true }).filter(name => /\.json$|\.tmp$/.test(name)), []);
});

test('releasing a page immediately retires pending native confirmations and its editor grant', async t => {
  const f = fixture(t);
  let accept;
  f.window.showWarningMessage = (text, options, yes) => new Promise(resolve => { accept = () => resolve(yes); });
  const editor = await f.open(f.claude);
  const save = () => f.save(editor, '{"hooks":{}}');
  const pending = save();
  f.host.release(f.binding.page.view);
  assert.equal((await pending).success, false);
  accept();
  assert.equal((await save()).success, false);
  assert.equal(read(f.claude), before);
});

test('restoring the first hook in a local overrides file reinstates the absence of the key', async t => {
  const f = fixture(t);
  const original = '{ "env": { "name": "value" } }\n';
  const path = write(join(dirname(f.claude), 'settings.local.json'), original);
  const editor = await f.open(path);
  const saved = await f.save(editor, '{"hooks":{"Stop":[]}}');
  assert.equal(saved.success, true);
  assert.equal((await f.restore(saved)).success, true);
  assert.equal(read(path), original);
});

test('catalog masks decoded hook secrets without changing toggle identity or source definitions', async t => {
  const f = fixture(t);
  const handler = { ...command('echo TOKEN=private-arg'), custom: { apiKey: ['private-field'] } };
  const source = JSON.stringify({ hooks: { Stop: [{
    matcher: 'Bash; Bearer\tprivate-value==; password: private-pass; label=green',
    hooks: [handler],
  }] } });
  write(f.claude, source);
  write(f.json, source);
  const config = read(f.config) + '[[hooks.Stop]]\nmatcher="OPENAI_API_KEY=private-key; CUSTOM_ACCESS_TOKEN=private-data; \\"token\\":\\"private-value\\""\n'
    + 'hooks=[{type="command", command="run --secret private-arg", config={token="private-field"}}]\n';
  write(f.config, config);
  const catalog = await f.catalog();
  assert.equal(catalog.items.length, 3);
  assert.equal(JSON.stringify(catalog).includes('private-'), false);
  assert.equal(read(f.config), config);
  for (const location of [f.json, f.claude]) {
    const item = catalog.items.find(row => row.rawLocation === location);
    assert.equal(item.matcher, 'Bash; Bearer\t<redacted>; password: <redacted>; label=green');
    assert.equal((await f.toggle({ ...item, matcher: 'other' })).success, false);
    assert.equal(read(location), source);
    assert.equal((await f.toggle(item)).success, true);
    const next = (await f.catalog()).items.find(row => row.sourceId === item.sourceId);
    assert.equal(next.enabled, false);
    assert.equal((await f.toggle(next)).success, true);
    assert.deepEqual(JSON.parse(read(location)), JSON.parse(source));
  }
});

test('matcher redaction covers prefixed names, escaped separators and incomplete quotes across providers', async t => {
  const f = fixture(t);
  const examples = [
    ['mySecretValue=private-prefix; label=green', 'mySecretValue=<redacted>; label=green'],
    ['GITHUB_TOKEN=private-a\\,private-b\\;private-c; show', 'GITHUB_TOKEN=<redacted>; show'],
    ['password="a\\",private-b;private-c" suffix; ok', 'password=<redacted>; ok'],
    ["api_key='private-key,\nprivate-suffix; still-hidden", 'api_key=<redacted>'],
    ['"access-token":"private-token"; credential\\u003dprivate-value', '"access-token":<redacted>; credential\\u003d<redacted>'],
  ];
  const source = JSON.stringify({ hooks: { Stop: examples.map(([matcher]) => ({ matcher, hooks: [command('run')] })) } });
  write(f.claude, source);
  write(f.json, source);
  const catalog = await f.catalog();
  for (const location of [f.json, f.claude]) {
    const rows = catalog.items.filter(row => row.rawLocation === location);
    assert.deepEqual(rows.map(row => row.matcher), examples.map(([, expected]) => expected));
    assert.equal(read(location), source);
  }
  assert.doesNotMatch(JSON.stringify(catalog), /private-/);
});

test('catalog masks credential patterns while toggle identity stays bound to the original hook', async t => {
  const f = fixture(t);
  const examples = ['API_KEY\\s*=\\s*PRIVATE_C', 'TOKEN\\=PRIVATE_D', '"Authorization"\\s*:\\s*"Basic PRIVATE_F"',
    'Bash(.*--token PRIVATE_B.*)', 'Bash(.*Bearer\\s+PRIVATE_G.*)', 'password=masked; TOKEN\\=PRIVATE_H',
    'Bearer part\\.PRIVATE_SUFFIX; label=green'];
  const source = JSON.stringify({ hooks: { PreToolUse: examples.map(matcher => ({ matcher, hooks: [command('run')] })) } });
  write(f.claude, source);
  write(f.json, source);
  const catalog = await f.catalog();
  assert.doesNotMatch(JSON.stringify(catalog), /PRIVATE_/);
  assert.equal(read(f.claude), source);
  assert.equal(read(f.json), source);
  for (const file of [f.claude, f.json]) {
    const rows = (await f.catalog()).items.filter(row => row.rawLocation === file);
    assert.equal(rows.length, examples.length);
    assert.equal((await f.toggle(rows[1])).success, true);
    const after = (await f.catalog()).items.filter(row => row.rawLocation === file);
    assert.deepEqual(after.map(row => row.enabled), rows.map((_, i) => i !== 1));
    assert.equal((await f.toggle(after[1])).success, true);
    assert.deepEqual(JSON.parse(read(file)), JSON.parse(source));
  }
});
