import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, sep } from 'node:path';

function seedProviders(home) {
  const demo = { id: 'demo', name: 'Demo Claude', settingsConfig: {
    env: { ANTHROPIC_BASE_URL: 'https://example.invalid', ANTHROPIC_AUTH_TOKEN: 'demo-only' },
  } };
  const codex = { id: 'demo', name: 'Demo Codex', authJson: '{"OPENAI_API_KEY":"demo-only"}',
    configToml: 'model_provider = "demo"\n[model_providers.demo]\nname = "demo"\nbase_url = "https://example.invalid"\n' };
  const config = {
    version: 2,
    claude: { current: '__cli_login__', providers: { demo } },
    codex: { current: '__codex_cli_login__', localConfigAuthorized: true, providers: { demo: codex } },
  };
  writeFileSync(join(home, '.codemoss/config.json'), JSON.stringify(config, null, 2), { mode: 0o600 });
  writeFileSync(join(home, '.claude/settings.json'), '{"env":{"KEEP_ME":"yes"}}\n');
  writeFileSync(join(home, '.codex/config.toml'), '# keep this comment\n[features]\nkeep_me = true\n');
}

export function seedSession(home, cwd, sessionId, rows) {
  const directory = join(home, '.claude/projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(directory, { recursive: true });
  const file = join(directory, sessionId + '.jsonl');
  const items = typeof rows === 'string' ? [{ type: 'user', timestamp: new Date().toISOString(),
    message: { role: 'user', content: rows } }] : rows;
  writeFileSync(file, items.map(item => JSON.stringify({ ...item, sessionId, cwd, entrypoint: 'claude-vscode' }))
    .join('\n') + '\n', { flag: 'wx', mode: 0o600 });
  return file;
}

export function repairProfile() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-repair-')));
  for (const folder of ['home/.claude', 'home/.codex', 'home/.codemoss', 'data/User', 'extensions', 'P', 'Q', 'tmp']) {
    const dir = join(root, folder);
    mkdirSync(dir, { recursive: true });
    if (!realpathSync(dir).startsWith(root + sep)) throw new Error('Unexpected profile path');
  }
  const home = join(root, 'home');
  const env = {
    HOME: home, USERPROFILE: home, CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
    PATH: [dirname(process.execPath), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
    LANG: process.env.LANG || 'en_US.UTF-8', TMPDIR: join(root, 'tmp'),
  };
  const p = join(root, 'P');
  seedProviders(home);
  const history = [
    seedSession(home, p, 'demo-target', 'P target'),
    seedSession(home, join(root, 'Q'), 'demo-target', 'Q target'),
    seedSession(home, p, 'demo-reference', 'P reference to demo-target'),
  ];
  writeFileSync(join(root, 'data/User/settings.json'), JSON.stringify({
    'extensions.autoUpdate': false, 'extensions.autoCheckUpdates': false, 'git.autofetch': false,
    'telemetry.telemetryLevel': 'off', 'update.mode': 'none', 'ccGui.nodePath': process.execPath,
  }));
  for (const name of ['one', 'two', 'three']) {
    writeFileSync(join(p, name + '.js'), "const owner = 'user';\nconst value = 1;\n");
  }
  // A temporary HOME on macOS does not have a login keychain. This setting
  // applies only to the disposable VS Code window and its installation.
  const codeArgs = [
    '--user-data-dir', join(root, 'data'), '--extensions-dir', join(root, 'extensions'),
    '--use-inmemory-secretstorage',
  ];
  return { root, env, history, codeArgs };
}
