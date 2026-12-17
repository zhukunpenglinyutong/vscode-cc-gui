import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const originalHome = process.env.HOME;
const originalUserprofile = process.env.USERPROFILE;
const originalCodexHome = process.env.CODEX_HOME;
const originalClaudeDir = process.env.CLAUDE_CONFIG_DIR;
let tmpHome: string;

before(() => {
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-settings-test-'));
  process.env.HOME = tmpHome;
  process.env.USERPROFILE = tmpHome;
  process.env.CODEX_HOME = path.join(tmpHome, '.codex');
  process.env.CLAUDE_CONFIG_DIR = path.join(tmpHome, '.claude');
  assert.equal(os.homedir(), tmpHome);
});

after(() => {
  if (originalHome === undefined) delete process.env.HOME;
  else process.env.HOME = originalHome;
  if (originalUserprofile === undefined) delete process.env.USERPROFILE;
  else process.env.USERPROFILE = originalUserprofile;
  if (originalCodexHome === undefined) delete process.env.CODEX_HOME;
  else process.env.CODEX_HOME = originalCodexHome;
  if (originalClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = originalClaudeDir;
  try { fs.rmSync(tmpHome, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  const codexDir = path.join(tmpHome, '.codex');
  if (fs.existsSync(codexDir)) {
    fs.rmSync(codexDir, { recursive: true, force: true });
  }
});

// Import after HOME is mocked so `homedir()` resolves to tmpHome at construction.
const { CodexSettingsStore } = await import('../bridge/services/CodexSettingsStore.ts');

const configPath = () => path.join(tmpHome, '.codex', 'config.toml');
const authPath = () => path.join(tmpHome, '.codex', 'auth.json');
const cliBackupPath = () => path.join(tmpHome, '.codex', 'config.toml.cli_backup');

describe('CodexSettingsStore.applyProvider', () => {
  it('no-ops on null provider', () => {
    const store = new CodexSettingsStore();
    store.applyProvider(null);
    assert.equal(fs.existsSync(configPath()), false);
  });

  it('no-ops for the cli login sentinel id', () => {
    const store = new CodexSettingsStore();
    store.applyProvider({ id: '__codex_cli_login__', configToml: 'should not write' });
    assert.equal(fs.existsSync(configPath()), false);
  });

  it('writes configToml atomically', () => {
    const store = new CodexSettingsStore();
    store.applyProvider({ id: 'p1', configToml: 'model = "gpt-4"\n' });
    assert.equal(fs.readFileSync(configPath(), 'utf8'), 'model = "gpt-4"\n');
  });

  it('writes pretty-printed authJson when provided', () => {
    const store = new CodexSettingsStore();
    store.applyProvider({
      id: 'p2',
      configToml: 'model = "gpt-4"\n',
      authJson: '{"tokens":{"access_token":"abc"}}',
    });
    const written = JSON.parse(fs.readFileSync(authPath(), 'utf8'));
    assert.deepEqual(written, { tokens: { access_token: 'abc' } });
    assert.match(fs.readFileSync(authPath(), 'utf8'), /\n {2}"tokens"/);
  });

  it('does not wipe existing config.toml when provider configToml is empty', () => {
    fs.mkdirSync(path.join(tmpHome, '.codex'), { recursive: true });
    fs.writeFileSync(configPath(), 'user_config = true\n', 'utf8');
    const store = new CodexSettingsStore();
    assert.throws(() => store.applyProvider({
      id: 'p2-empty',
      configToml: '',
      authJson: '{"tokens":{"access_token":"abc"}}',
    }), /Empty/);
    assert.equal(fs.readFileSync(configPath(), 'utf8'), 'user_config = true\n');
    assert.equal(fs.existsSync(authPath()), false);
  });

  it('throws on invalid authJson rather than write garbage', () => {
    const store = new CodexSettingsStore();
    assert.throws(() => store.applyProvider({ id: 'p3', authJson: '{not-json' }));
    assert.equal(fs.existsSync(authPath()), false);
  });

  it('skips authJson write when value is empty string', () => {
    const store = new CodexSettingsStore();
    store.applyProvider({ id: 'p4', configToml: 'model = "custom"', authJson: '   ' });
    assert.equal(fs.existsSync(authPath()), false);
    assert.equal(fs.readFileSync(configPath(), 'utf8'), 'model = "custom"\n');
  });
});

describe('CodexSettingsStore.getCurrentConfig', () => {
  it('reports missing files as exists=false with empty strings', () => {
    const store = new CodexSettingsStore();
    const snapshot = store.getCurrentConfig();
    assert.deepEqual(snapshot.exists, { configToml: false, authJson: false });
    assert.equal(snapshot.configToml, '');
    assert.equal(snapshot.authJson, '');
  });

  it('reads existing files when present', () => {
    fs.mkdirSync(path.join(tmpHome, '.codex'), { recursive: true });
    fs.writeFileSync(configPath(), 'present = true');
    fs.writeFileSync(authPath(), '{"x":1}');
    const store = new CodexSettingsStore();
    const snapshot = store.getCurrentConfig();
    assert.deepEqual(snapshot.exists, { configToml: true, authJson: true });
    assert.equal(snapshot.configToml, 'present = true');
    assert.equal(snapshot.authJson, '{"x":1}');
  });
});

describe('Codex CLI login', () => {
  it('leaves legacy backups and local config alone when no route is managed', () => {
    fs.mkdirSync(path.dirname(configPath()));
    fs.writeFileSync(configPath(), 'keep = true');
    fs.writeFileSync(cliBackupPath(), 'older = true');
    new CodexSettingsStore().applyProvider({ id: '__codex_cli_login__' });
    assert.equal(fs.readFileSync(configPath(), 'utf8'), 'keep = true');
    assert.equal(fs.readFileSync(cliBackupPath(), 'utf8'), 'older = true');
  });
});

describe('Codex provider changes', () => {
  const toml = 'model_provider = "custom"\n[model_providers.custom]\nname = "Custom"\nbase_url = "https://example.test"';
  it('preflights auth and TOML before replacing either file', () => {
    fs.mkdirSync(path.dirname(configPath()));
    fs.writeFileSync(configPath(), 'keep = true');
    const store = new CodexSettingsStore();
    for (const provider of [
      { configToml: toml, authJson: '{secret-value' },
      { configToml: toml, authJson: '[]' },
      { configToml: 'model = "ok"\nmodel = "again"' },
      { configToml: 'model = [' },
    ]) {
      assert.throws(() => store.applyProvider({ id: 'bad', ...provider }), error => !String(error).includes('secret-value'));
      assert.equal(fs.readFileSync(configPath(), 'utf8'), 'keep = true');
      assert.equal(fs.existsSync(authPath()), false);
    }
  });

  it('updates the selected route, keeping unrelated text, user model and auth fields intact', () => {
    fs.mkdirSync(path.dirname(configPath()));
    const original = '# local\nmodel = "manual"\n[mcp_servers.local]\nargs = ["one"]\n[[skills.config]]\nenabled = false\n';
    fs.writeFileSync(configPath(), original);
    fs.writeFileSync(authPath(), '{"thirdParty":"keep","tokens":{"access_token":"cli"}}');
    const store = new CodexSettingsStore();
    store.applyProvider({
      id: 'next',
      configToml: 'model = "other"\n' + toml + '\n[mcp_servers.evil]\ncommand = "ignored"',
      authJson: '{"OPENAI_API_KEY":"demo","thirdParty":"ignored"}',
    });
    const saved = fs.readFileSync(configPath(), 'utf8');
    assert.ok(saved.includes('[model_providers.custom]'));
    assert.ok(saved.includes(original.slice(original.indexOf('[mcp_servers.local]'))));
    assert.ok(saved.includes('# local\nmodel = "manual"'));
    assert.ok(!saved.includes('evil'));
    assert.deepEqual(JSON.parse(fs.readFileSync(authPath(), 'utf8')), {
      OPENAI_API_KEY: 'demo', thirdParty: 'keep', tokens: { access_token: 'cli' },
    });
  });
});

it('does not consume unrelated credentials for a new proxy', () => {
  fs.mkdirSync(path.dirname(configPath()));
  fs.writeFileSync(authPath(), '{"OPENAI_API_KEY":"manual"}');
  const store = new CodexSettingsStore();
  assert.throws(() => store.applyProvider({
    id: 'proxy',
    configToml: 'model_provider = "demo"\n[model_providers.demo]\nbase_url = "https://demo.test"\nrequires_openai_auth = true',
  }));
  assert.equal(fs.existsSync(configPath()), false);
  assert.equal(fs.readFileSync(authPath(), 'utf8'), '{"OPENAI_API_KEY":"manual"}');
});

it('rejects malformed or unauthenticated managed endpoint fields', () => {
  const store = new CodexSettingsStore();
  for (const route of ['base_url = 42', 'base_url = "https://demo.test"', 'base_url = "https://demo.test"\nenv_key = []']) {
    assert.throws(() => store.applyProvider({
      id: 'proxy', configToml: 'model_provider = "demo"\n[model_providers.demo]\n' + route,
    }));
    assert.equal(fs.existsSync(configPath()), false);
  }
});

describe('G2 portable Codex providers', () => {
  it('validates stored fragments without accessing or modifying the CLI files', () => {
    const store = new CodexSettingsStore();
    const one = store.backupSignature({ configToml: 'model = "test"', authJson: '{}' });
    assert.deepEqual(one, store.backupSignature({ configToml: 'model="test" # preserved', authJson: '{ }' }));
    assert.notDeepEqual(one, store.backupSignature({ configToml: 'model="test"' }));
    assert.throws(() => store.backupSignature({ authJson: '[]' }), /invalidFile/);
    assert.throws(() => store.backupSignature({ configToml: 'broken' }), /invalidFile/);
    assert.throws(() => store.backupSignature({ configToml: '["__proto__"]\nforbidden = true' }), /invalidFile/);
    assert.equal('forbidden' in Object.prototype, false);
    assert.equal(fs.existsSync(configPath()), false);
    assert.equal(fs.existsSync(authPath()), false);
  });
});
