import assert from 'node:assert/strict';
import test from 'node:test';
import { homedir, tmpdir } from 'node:os';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import initSql from '../ai-bridge/node_modules/sql.js/dist/sql-wasm.js';
import { loadHost } from './test/load-host.mjs';

const backup = 'provider_backup';
const choose = 'open_file_chooser_for_codex_cc_switch';
const preview = 'preview_codex_cc_switch_import';
const save = 'save_imported_codex_providers';
const secret = 'test-only-sensitive-value';
const configToml = 'model="offline"';
const auth = { OPENAI_API_KEY: secret };
const supplier = { name: 'old', configToml, authJson: JSON.stringify(auth) };
const read = file => fs.readFileSync(file, 'utf8');
const uri = fsPath => ({ fsPath, scheme: 'file' });

function fixture(t) {
  const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), 'backup-g-')));
  const oldEnv = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in oldEnv)) delete process.env[key];
    Object.assign(process.env, oldEnv);
    fs.rmSync(home, { recursive: true, force: true });
  });
  Object.assign(process.env, { HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex'),
    CLAUDE_CONFIG_DIR: join(home, '.claude') });
  assert.equal(homedir(), home);
  for (const name of ['.cc-switch', '.codemoss', '.claude', '.codex', 'P']) fs.mkdirSync(join(home, name));
  const file = join(home, 'P', 'test.json');
  const config = join(home, '.codemoss', 'config.json');
  const db = join(home, '.cc-switch', 'cc-switch.db');
  const before = JSON.stringify({ codex: { current: 'prior', providers: { prior: supplier } } });
  fs.writeFileSync(config, before);
  const workspace = { isTrusted: true, textDocuments: [] };
  const window = {
    showOpenDialog: async () => [uri(file)], showSaveDialog: async () => uri(file),
    showWarningMessage: async (_, __, yes) => yes, showInputBox: async () => 'fixture 密码🔐',
  };
  const { ProviderBackupHandler } = loadHost('src/bridge/handlers/ProviderBackupHandler.ts',
    { workspace, window, env: { language: 'en' }, Uri: { file: uri } });
  const { ProviderStore } = loadHost('src/bridge/services/ProviderStore.ts');
  const store = new ProviderStore({ extensionPath: fileURLToPath(new URL('../', import.meta.url)) });
  const handler = new ProviderBackupHandler(store);
  const messages = [];
  const webview = { postMessage: async value => { messages.push(value); return true; } };
  const binding = { page: { view: webview } };
  let next = 0;
  async function send(event, action, data = {}, owner = binding) {
    const requestId = 'req-' + ++next;
    const content = JSON.stringify({ action, requestId, engine: 'codex', ...data });
    await handler.handle({ event, content, webview: owner.page.view }, owner);
    assert.equal(JSON.stringify(messages).includes(secret), false);
    return messages.find(m => m.type === 'provider_backup_result' && m.requestId === requestId);
  }
  return { db, file, config, before, workspace, window, binding, send, webview, messages };
}

test('G2 protected backup with native password, stale source, page boundary and add-only restoration', async t => {
  const { file, config, before, send, window, webview } = fixture(t);
  assert.equal((await send(backup, 'export')).exported, 1);
  assert.equal(read(file).includes(secret), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const snapshot = read(file);
  const password = window.showInputBox;
  window.showInputBox = async () => 'incorrect';
  assert.equal((await send(backup, 'select')).status, 'wrongPassword');
  assert.equal(read(config), before);
  window.showInputBox = password;
  fs.writeFileSync(config, '{}');
  const { selection, rows } = await send(backup, 'select');
  assert.deepEqual(rows, [{ name: 'old', status: 'new' }]);
  const data = { selection, indices: [0], providers: [{ id: 'injected' }] };
  const other = { page: { view: { ...webview } } };
  assert.equal((await send(backup, 'import', data, other)).status, 'changed');
  fs.appendFileSync(file, ' ');
  assert.equal((await send(backup, 'import', data)).status, 'changed');
  fs.writeFileSync(file, snapshot);
  assert.equal((await send(backup, 'import', data)).status, 'changed');
  assert.equal(read(config), '{}');
  data.selection = (await send(backup, 'select')).selection;
  assert.equal((await send(backup, 'import', data)).imported, 1);
  const saved = JSON.parse(read(config));
  assert.equal(saved.codex.current, '');
  assert.equal(saved.codex.providers.injected, undefined);
  assert.equal(Object.keys(saved.codex.providers).length, 1);
});

test('G2 plaintext requires explicit consent, new destination and live page', async t => {
  const { file, config, before, send, window, binding } = fixture(t);
  window.showInputBox = async () => '';
  window.showWarningMessage = async () => undefined;
  assert.equal((await send(backup, 'export')).status, 'cancelled');
  assert.equal(fs.existsSync(file), false);
  window.showWarningMessage = async (_, __, yes) => yes;
  assert.equal((await send(backup, 'export')).status, 'success');
  const raw = read(file);
  assert.equal(JSON.parse(raw).encrypted, false);
  assert.equal((await send(backup, 'export')).status, 'exists');
  assert.equal(read(file), raw);
  window.showSaveDialog = async () => uri(config);
  assert.equal((await send(backup, 'export')).status, 'invalidFile');
  window.showSaveDialog = async () => {
    binding.page.view = {};
    return uri(file + '.json');
  };
  assert.equal((await send(backup, 'export')).status, 'cancelled');
  assert.equal(fs.existsSync(file + '.json'), false);
  assert.equal(read(config), before);
});

async function database(path) {
  const sql = await initSql();
  const db = new sql.Database();
  db.run('CREATE TABLE providers(id TEXT,name TEXT,app_type TEXT,settings_config TEXT)');
  function row(id, name, engine, settings) {
    db.run('INSERT INTO providers VALUES (?,?,?,?)', [id, name, engine, JSON.stringify(settings)]);
  }
  row('a', 'alias', 'codex', { config: configToml, auth });
  row('prior', 'conflicting', 'codex', { config: 'model="new"', auth });
  row('c', 'new', 'codex', { config: 'model="another"', auth });
  row('d', 'bad', 'codex', { config: 'not TOML', auth });
  row('e', 'ignored', 'claude', { config: configToml, auth });
  fs.writeFileSync(path, db.export());
  db.close();
}

test('G2 cc-switch chooses only Codex rows, exposes counts without credentials and detects external writes', async t => {
  const { db, config, before, send, window } = fixture(t);
  await database(db);
  const source = fs.readFileSync(db);
  window.showOpenDialog = async () => [uri(db)];
  const first = await send(choose);
  assert.equal(first.status, 'success');
  assert.deepEqual(first.rows.map(row => row.status), ['duplicate', 'conflict', 'new', 'invalid']);
  const data = { selection: first.selection, indices: [1, 2] };
  fs.writeFileSync(config, '{}');
  assert.equal((await send(save, '', data)).status, 'changed');
  assert.equal(read(config), '{}');
  fs.writeFileSync(config, before);
  data.selection = (await send(preview)).selection;
  assert.equal((await send(save, '', data)).imported, 2);
  const saved = JSON.parse(read(config));
  assert.equal(saved.codex.current, 'prior');
  assert.equal(saved.codex.providers.prior.configToml, configToml);
  assert.equal(Object.keys(saved.codex.providers).length, 3);
  assert.equal(fs.readFileSync(db).equals(source), true);
  fs.writeFileSync(db + '-wal', 'not-empty');
  assert.equal((await send(preview)).status, 'liveDatabase');
});

test('G2 late native confirmation, concurrent operation, trust removal and timeout leave config untouched', async t => {
  const { db, config, before, send, window, workspace } = fixture(t);
  await database(db);
  let answer;
  window.showWarningMessage = (_, __, yes) => new Promise(resolve => { answer = () => resolve(yes); });
  const first = await send(preview);
  const pending = send(save, '', { selection: first.selection, indices: [2] });
  assert.equal((await send(preview)).status, 'busy');
  workspace.isTrusted = false;
  answer();
  assert.equal((await pending).status, 'cancelled');
  workspace.isTrusted = true;
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.now() });
  const second = await send(preview);
  const late = send(save, '', { selection: second.selection, indices: [2] });
  t.mock.timers.tick(181000);
  answer();
  assert.equal((await late).status, 'cancelled');
  assert.equal(read(config), before);
});

test('G2 superseded token cannot invalidate a newer preview, and dirty documents veto writes', async t => {
  const { db, config, before, send, workspace } = fixture(t);
  await database(db);
  const first = await send(preview);
  const next = await send(preview);
  assert.equal((await send(save, '', { selection: first.selection, indices: [2] })).status, 'changed');
  assert.equal((await send(save, '', { selection: next.selection, indices: [2] })).imported, 1);
  fs.writeFileSync(config, before);
  const selected = await send(preview);
  workspace.textDocuments.push({ isDirty: true, uri: uri(config) });
  assert.equal((await send(save, '', { selection: selected.selection, indices: [2] })).status, 'changed');
  assert.equal(read(config), before);
});

test('a file created at the publish boundary wins, the source and external bytes survive', t => {
  const {file,config,before} = fixture(t);
  const {readSnapshot} = loadHost('src/bridge/services/configTransaction.ts');
  const external = 'created by another application';
  const race = operation => (from,to) => {
    if (to === file) fs.writeFileSync(to,external,{flag:'wx'});
    return operation(from,to);
  };
  const {saveBackup} = loadHost('src/bridge/services/providerBackupFiles.ts',{},{
    fs:{...fs,renameSync:race(fs.renameSync),linkSync:race(fs.linkSync)},
  });
  assert.throws(()=>saveBackup(file,'private backup',readSnapshot(config)),/exists/);
  assert.equal(read(file),external);
  assert.equal(read(config),before);
  assert.deepEqual(fs.readdirSync(join(homedir(),'P')),['test.json']);
});
