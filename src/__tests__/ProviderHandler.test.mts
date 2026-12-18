import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { loadHost } from '../../scripts/test/load-host.mjs';

const previous = { ...process.env };
let home: string;
let shared: string;
let config: string;
let auth: string;
let claude: string;
const oldToml = '# original\nmodel = "user"\n[mcp_servers.local]\ncommand = "keep"\n';
const providerToml = 'model_provider = "demo"\n[model_providers.demo]\nname = "demo"\nbase_url = "https://example.test"';
const oldAuth = '{"tokens":{"access_token":"old-cli"},"thirdParty":1}';
const activeId = () => JSON.parse(fs.readFileSync(shared, 'utf8')).codex.current;

function seed(authJson = '{"OPENAI_API_KEY":"simulated-key"}', configToml = providerToml) {
  fs.writeFileSync(shared, JSON.stringify({
    version: 2, extra: true,
    claude: { current: '', providers: { c: { id: 'c', settingsConfig: { env: { ANTHROPIC_AUTH_TOKEN: 'simulated-key' } } } } },
    codex: { current: '__codex_cli_login__', localConfigAuthorized: true, providers: { demo: { id: 'demo', configToml, authJson } } },
  }));
}

function seedManaged(configToml: string, authJson: string) {
  const state = JSON.parse(fs.readFileSync(shared, 'utf8'));
  state.codex.providers.previous = { id: 'previous', configToml, authJson };
  state.codex.current = 'previous';
  state.codex.localConfigAuthorized = false;
  fs.writeFileSync(shared, JSON.stringify(state));
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'provider-handler-'));
  process.env.HOME = process.env.USERPROFILE = home;
  process.env.CLAUDE_CONFIG_DIR = path.join(home, '.claude');
  process.env.CODEX_HOME = path.join(home, '.codex');
  assert.equal(os.homedir(), home);
  for (const dir of ['.codemoss', '.claude', '.codex']) fs.mkdirSync(path.join(home, dir));
  shared = path.join(home, '.codemoss', 'config.json');
  config = path.join(home, '.codex', 'config.toml');
  auth = path.join(home, '.codex', 'auth.json');
  claude = path.join(home, '.claude', 'settings.json');
  fs.writeFileSync(config, oldToml, { mode: 0o640 });
  fs.writeFileSync(auth, oldAuth);
  seed();
});
afterEach(() => {
  for (const name of ['HOME', 'USERPROFILE', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) {
    const old = previous[name];
    if (old === undefined) delete process.env[name];
    else process.env[name] = old;
  }
  fs.rmSync(home, { recursive: true, force: true });
});

async function send(
  id = 'demo', event = 'switch_codex_provider', overrides: Partial<typeof fs> = {}, updates?: Record<string, unknown>,
) {
  const { ProviderHandler } = loadHost('src/bridge/handlers/ProviderHandler.ts', {}, { fs: { ...fs, ...overrides } });
  const logs: string[] = [];
  const messages: { type: string; content: string; current: string }[] = [];
  const handler = new ProviderHandler({
    extensionContext: { globalState: { get: () => undefined } },
    log: { appendLine: (line: string) => logs.push(line) },
  });
  await handler.handle({
    event, content: JSON.stringify({ id, requestId: 'r1', orderedIds: ['demo'], updates }),
    webview: { postMessage: (message: { type: string; content: string }) => messages.push({ ...message, current: activeId() }) },
  });
  assert.doesNotMatch(JSON.stringify(logs), /simulated-key/);
  const result = messages.find(m => m.type === 'provider_write_result');
  assert.ok(result);
  const reply = JSON.parse(result.content);
  assert.equal(reply.requestId, 'r1');
  if (!reply.success) {
    assert.equal(messages.length, 1);
    assert.doesNotMatch(result.content, /simulated-key/);
  }
  return { reply, messages };
}

describe('ProviderHandler switches', () => {
  it('reports bad auth and empty routing data without activation', async () => {
    const invalid = [['{simulated-key', providerToml], ['{"OPENAI_API_KEY":"demo"}', '  ']];
    for (const values of invalid) {
      seed(...values);
      const original = fs.readFileSync(shared);
      assert.equal((await send()).reply.success, false);
      assert.deepEqual(fs.readFileSync(shared), original);
      assert.equal(fs.readFileSync(config, 'utf8'), oldToml);
      assert.equal(fs.readFileSync(auth, 'utf8'), oldAuth);
    }
  });

  it('restores bytes and permissions when the next replacement fails and removes temporary files', async () => {
    const original = fs.readFileSync(shared);
    const mode = fs.statSync(config).mode;
    const { reply } = await send('demo', undefined, {
      renameSync(from, to) {
        if (to === auth) throw new Error('simulated-key');
        fs.renameSync(from, to);
      },
    });
    assert.equal(reply.success, false);
    assert.deepEqual(fs.readFileSync(shared), original);
    assert.equal(fs.readFileSync(config, 'utf8'), oldToml);
    assert.equal(fs.statSync(config).mode, mode);
    assert.deepEqual(fs.readdirSync(path.dirname(config)).sort(), ['auth.json', 'config.toml']);
    assert.deepEqual(fs.readdirSync(path.dirname(shared)), ['config.json']);
  });

  it('detects concurrent changes to both targets and does not undo the other writer', async () => {
    const { reply } = await send('demo', undefined, {
      renameSync(from, to) {
        fs.renameSync(from, to);
        if (to === config) {
          fs.writeFileSync(auth, '{"thirdParty":2}');
          fs.writeFileSync(config, 'external = true');
        }
      },
    });
    assert.equal(reply.success, false);
    assert.match(reply.error, /conflict/i);
    assert.equal(activeId(), '__codex_cli_login__');
    assert.equal(fs.readFileSync(config, 'utf8'), 'external = true');
    assert.equal(fs.readFileSync(auth, 'utf8'), '{"thirdParty":2}');
  });

  it('notifies the UI only after a complete switch and removes provider routing on CLI login', async () => {
    const { reply, messages } = await send();
    assert.ok(reply.success);
    assert.ok(messages.every(m => m.current === 'demo'));
    assert.ok(messages.some(m => m.type === 'update_codex_providers'));
    assert.match(fs.readFileSync(config, 'utf8'), /model_provider = "demo"/);
    assert.match(fs.readFileSync(auth, 'utf8'), /simulated-key/);
    assert.ok((await send('__codex_cli_login__')).reply.success);
    assert.equal(activeId(), '__codex_cli_login__');
    assert.doesNotMatch(fs.readFileSync(config, 'utf8'), /demo/);
    assert.ok(fs.readFileSync(config, 'utf8').includes(oldToml));
    assert.deepEqual(JSON.parse(fs.readFileSync(auth, 'utf8')), JSON.parse(oldAuth));
  });

  it('rejects malformed Claude settings and leaves hand edits intact on CLI login', async () => {
    fs.writeFileSync(claude, '{simulated-key');
    assert.equal((await send('c', 'switch_provider')).reply.success, false);
    assert.equal(fs.readFileSync(claude, 'utf8'), '{simulated-key');
    assert.equal(JSON.parse(fs.readFileSync(shared, 'utf8')).claude.current, '');
    fs.writeFileSync(claude, '{"env":{"MANUAL":"keep"},"hooks":{},"skills":{}}');
    assert.ok((await send('c', 'switch_provider')).reply.success);
    assert.match(fs.readFileSync(claude, 'utf8'), /simulated-key/);
    assert.ok((await send('__cli_login__', 'switch_provider')).reply.success);
    assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')), { env: { MANUAL: 'keep' }, hooks: {}, skills: {} });
  });
});

describe('provider write conflicts', () => {
  it('rechecks unchanged auth data before activating', async () => {
    seedManaged(oldToml, '{"OPENAI_API_KEY":"simulated-key"}');
    const original = fs.readFileSync(shared);
    fs.writeFileSync(auth, '{"OPENAI_API_KEY":"simulated-key"}');
    const { reply } = await send('demo', undefined, {
      renameSync(from, to) {
        fs.renameSync(from, to);
        if (to === config) fs.writeFileSync(auth, '{"thirdParty":3}');
      },
    });
    assert.match(reply.error, /conflict/i);
    assert.deepEqual(fs.readFileSync(shared), original);
    assert.equal(fs.readFileSync(config, 'utf8'), oldToml);
    assert.equal(fs.readFileSync(auth, 'utf8'), '{"thirdParty":3}');
  });

  it('detects post-rename read failures, keeps the old activation and reports uncertain recovery', async () => {
    let unreadable = false;
    const { reply } = await send('demo', undefined, {
      renameSync(from, to) {
        fs.renameSync(from, to);
        if (to === config) unreadable = true;
      },
      readFileSync(file, ...args) {
        if (unreadable && file === config) throw new Error('read error');
        return fs.readFileSync(file, ...args);
      },
    });
    assert.equal(reply.success, false);
    assert.match(reply.error, /conflict|restore/i);
    assert.equal(activeId(), '__codex_cli_login__');
  });

  it('rejects a damaged current auth file without attempting writes', async () => {
    fs.writeFileSync(auth, '{unreadable');
    const { reply } = await send();
    assert.match(reply.error, /JSON/);
    assert.equal(fs.readFileSync(config, 'utf8'), oldToml);
    assert.equal(fs.readFileSync(auth, 'utf8'), '{unreadable');
  });

  it('does not follow symlinks in place of auth.json', async t => {
    if (process.platform === 'win32') return t.skip('symlink creation may need administrator privileges');
    fs.unlinkSync(auth);
    fs.symlinkSync(shared, auth);
    const { reply } = await send();
    assert.equal(reply.success, false);
    assert.equal(activeId(), '__codex_cli_login__');
    assert.equal(fs.readlinkSync(auth), shared);
  });

  it('uses private permissions, removes new files and restores baseline bytes if activation fails', async () => {
    fs.unlinkSync(auth);
    const { reply } = await send('demo', undefined, {
      renameSync(from, to) {
        if (to === shared) throw new Error('simulated-key');
        fs.renameSync(from, to);
      },
    });
    assert.equal(reply.success, false);
    assert.equal(fs.existsSync(auth), false);
    assert.equal(fs.readFileSync(config, 'utf8'), oldToml);
    assert.equal(activeId(), '__codex_cli_login__');
    assert.ok((await send()).reply.success);
    if (process.platform !== 'win32') {
      for (const file of [config, auth, shared]) assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    }
  });
});

it('rechecks the first config even when only auth was replaced', async () => {
  seedManaged(providerToml, '');
  fs.writeFileSync(config, providerToml);
  const { reply } = await send('demo', undefined, {
    renameSync(from, to) {
      fs.renameSync(from, to);
      if (to === auth) fs.writeFileSync(config, 'external = true');
    },
  });
  assert.match(reply.error, /conflict/i);
  assert.equal(activeId(), 'previous');
  assert.equal(fs.readFileSync(auth, 'utf8'), oldAuth);
  assert.equal(fs.readFileSync(config, 'utf8'), 'external = true');
});

it('can detach a known stale Claude route even after shared activation went missing', async () => {
  fs.writeFileSync(claude, JSON.stringify({ codemossProviderId: 'c', env: { ANTHROPIC_AUTH_TOKEN: 'simulated-key' } }));
  assert.ok((await send('__cli_login__', 'switch_provider')).reply.success);
  assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')), { env: {} });
});

describe('prevent credential and route mixing', () => {
  it('leaves unmanaged keys and OAuth tokens unchanged when a provider requests the same field', async () => {
    for (const [manual, supplied] of [
      ['{"OPENAI_API_KEY":"manual"}', '{"OPENAI_API_KEY":"simulated-key"}'],
      ['{"OPENAI_API_KEY":"simulated-key"}', '{"OPENAI_API_KEY":"simulated-key"}'],
      [oldAuth, '{"tokens":{"access_token":"simulated-key"}}'],
      ['{"OPENAI_API_KEY":"manual"}', '{"tokens":{"access_token":"simulated-key"}}'],
    ]) {
      seed(supplied);
      fs.writeFileSync(auth, manual);
      const original = fs.readFileSync(shared);
      const { reply } = await send();
      assert.match(reply.error, /conflict/i);
      assert.deepEqual(fs.readFileSync(shared), original);
      assert.equal(fs.readFileSync(auth, 'utf8'), manual);
      assert.equal(fs.readFileSync(config, 'utf8'), oldToml);
    }
  });

  it('rejects a credential change when a manual endpoint could receive it', async () => {
    seed('{"OPENAI_API_KEY":"simulated-key"}', 'model = "new"');
    for (const source of [
      'model_provider = "manual"\n[model_providers.manual]\nbase_url = "https://previous.invalid"',
      'openai_base_url = "https://previous.invalid"',
    ]) {
      fs.writeFileSync(config, source);
      const { reply } = await send();
      assert.match(reply.error, /conflict/i);
      assert.equal(fs.readFileSync(config, 'utf8'), source);
      assert.equal(fs.readFileSync(auth, 'utf8'), oldAuth);
      assert.equal(activeId(), '__codex_cli_login__');
    }
  });

  it('does not reuse the credentials of an unrelated same-ID endpoint', async () => {
    for (const setting of ['experimental_bearer_token = "manual"', 'env_key = "MANUAL"', 'http_headers = { key = "manual" }']) {
      const manual = '[model_providers.demo]\nbase_url = "https://previous.invalid"\n' + setting;
      fs.writeFileSync(config, manual);
      const { reply } = await send();
      assert.match(reply.error, /conflict/i);
      assert.equal(fs.readFileSync(config, 'utf8'), manual);
      assert.equal(fs.readFileSync(auth, 'utf8'), oldAuth);
      assert.equal(activeId(), '__codex_cli_login__');
    }
  });

  it('refuses a changed route credential while editing a managed provider', async () => {
    assert.ok((await send()).reply.success);
    const edited = fs.readFileSync(config, 'utf8') + '\nexperimental_bearer_token = "manual"';
    fs.writeFileSync(config, edited);
    const { reply } = await send();
    assert.match(reply.error, /conflict/i);
    assert.equal(fs.readFileSync(config, 'utf8'), edited);
    assert.equal(activeId(), 'demo');
  });

  it('declines a Claude switch over a manual endpoint or credential', async () => {
    for (const field of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']) {
      const manual = JSON.stringify({ env: { [field]: 'manual' } });
      fs.writeFileSync(claude, manual);
      const original = fs.readFileSync(shared);
      const { reply } = await send('c', 'switch_provider');
      assert.match(reply.error, /conflict/i);
      assert.deepEqual(fs.readFileSync(shared), original);
      assert.equal(fs.readFileSync(claude, 'utf8'), manual);
    }
  });

  it('does not send local auth.json in response to a write or revocation', async () => {
    for (const { messages, reply } of [
      await send(), await send('__codex_cli_login__'),
      await send('', 'revoke_codex_local_config_authorization'), await send('', 'sort_codex_providers'),
    ]) {
      assert.ok(reply.success);
      assert.equal(messages.some(message => message.type === 'update_current_codex_config'), false);
      assert.doesNotMatch(JSON.stringify(messages), /old-cli/);
    }
  });
});

it('requires local authorization even for explicit reads of Codex files', async () => {
  const { ProviderHandler } = loadHost('src/bridge/handlers/ProviderHandler.ts', {});
  const handler = new ProviderHandler({ extensionContext: { globalState: { get: () => undefined } } });
  const messages: { type: string; content: string }[] = [];
  const webview = { postMessage: (message: { type: string; content: string }) => messages.push(message) };
  await handler.handle({ event: 'get_current_codex_config', webview });
  assert.equal(messages[0].type, 'update_current_codex_config');
  assert.equal(JSON.parse(messages[0].content).authJson, oldAuth);
  assert.ok((await send()).reply.success);
  messages.length = 0;
  await handler.handle({ event: 'get_current_codex_config', webview });
  assert.equal(messages[0].type, 'provider_read_error');
  assert.doesNotMatch(JSON.stringify(messages), /old-cli|simulated-key/);
});

it('refuses to detach managed files after a manual key replacement', async () => {
  assert.ok((await send()).reply.success);
  const original = fs.readFileSync(config);
  const manual = '{"OPENAI_API_KEY":"manual"}';
  fs.writeFileSync(auth, manual);
  const { reply } = await send('__codex_cli_login__');
  assert.match(reply.error, /conflict/i);
  assert.equal(activeId(), 'demo');
  assert.equal(fs.readFileSync(auth, 'utf8'), manual);
  assert.deepEqual(fs.readFileSync(config), original);
});

describe('manual preferences are not owned by a matching preset', () => {
  it('preserves identical Codex models across selection, reselection and CLI login', async () => {
    const manual = 'model = "same" # handwritten\n';
    fs.writeFileSync(config, manual);
    seed(undefined, 'model = "same"\nmodel_reasoning_effort = "high"\n' + providerToml);
    assert.ok((await send()).reply.success);
    assert.deepEqual(JSON.parse(fs.readFileSync(shared, 'utf8')).codex.ccguiLocalPreferences, { id: 'demo', fields: ['model'] });
    assert.ok((await send()).reply.success);
    const update = { configToml: 'model = "different"\n' + providerToml };
    assert.ok((await send('demo', 'update_codex_provider', {}, update)).reply.success);
    assert.ok(fs.readFileSync(config, 'utf8').includes(manual));
    assert.ok((await send('__codex_cli_login__')).reply.success);
    assert.equal(JSON.parse(fs.readFileSync(shared, 'utf8')).codex.ccguiLocalPreferences, undefined);
    const final = fs.readFileSync(config, 'utf8');
    assert.ok(final.includes(manual));
    assert.doesNotMatch(final, /model_reasoning_effort|demo/);
  });

  it('preserves matching Claude preferences when changing providers and returning to CLI', async () => {
    const manual = { alwaysThinkingEnabled: true, env: { API_TIMEOUT_MS: '90000' } };
    fs.writeFileSync(claude, JSON.stringify(manual));
    const state = JSON.parse(fs.readFileSync(shared, 'utf8'));
    for (const id of ['first', 'second']) {
      const settingsConfig = { ...manual, topP: 0.2, env: { ...manual.env, ANTHROPIC_AUTH_TOKEN: 'simulated-key' } };
      state.claude.providers[id] = { id, settingsConfig };
    }
    fs.writeFileSync(shared, JSON.stringify(state));
    for (const id of ['first', 'second']) {
      assert.ok((await send(id, 'switch_provider')).reply.success);
      assert.deepEqual(JSON.parse(fs.readFileSync(shared, 'utf8')).claude.ccguiLocalPreferences, {
        id, fields: ['env.API_TIMEOUT_MS', 'alwaysThinkingEnabled'],
      });
    }
    assert.ok((await send('__cli_login__', 'switch_provider')).reply.success);
    assert.equal(JSON.parse(fs.readFileSync(shared, 'utf8')).claude.ccguiLocalPreferences, undefined);
    assert.deepEqual(JSON.parse(fs.readFileSync(claude, 'utf8')), manual);
  });
});
