import assert from 'node:assert/strict';
import { realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { activatePreview } from './runtime-c-host.mjs';
import { loadHost } from './load-host.mjs';

// Only explicitly selected CLI versions may participate in this matrix.
export async function realCli(t, overrides = '') {
  assert.equal(process.env.CODEX_CLI_REQUIRE_REAL, '1');
  const command = JSON.parse(process.env.CODEX_CLI_TEST_COMMAND);
  const version = process.env.CODEX_CLI_TEST_VERSION;
  assert.ok(Array.isArray(command) && command.length >= 1 && command.length <= 2 && command.every(isAbsolute));
  if (command.length === 2) assert.equal(realpathSync(command[0]), realpathSync(process.execPath));
  assert.match(version, /^\d+\.\d+\.\d+$/);
  const packaged = process.env.CCGUI_PACKAGED;
  const { root, bridge, vscode } = activatePreview(t, packaged);
  Object.assign(process.env, {
    CODEX_CLI_REQUIRE_REAL: '1', CODEX_CLI_TEST_VERSION: version, CODEX_BIN: realpathSync(command.at(-1)),
    NO_PROXY: '127.0.0.1', HTTP_PROXY: 'http://127.0.0.1:1', HTTPS_PROXY: 'http://127.0.0.1:1',
  });
  const config = join(process.env.CODEX_HOME, 'config.toml');
  const settings = overrides + 'cli_auth_credentials_store = "file"\ncheck_for_update_on_startup = false\n[analytics]\nenabled = false\n';
  writeFileSync(config, settings);
  const { probeCodex } = loadHost('src/codexCliIntegrity.ts');
  const cli = await probeCodex(packaged || process.cwd(), process.execPath);
  assert.equal(cli.status, 'ready');
  assert.equal(cli.version, version);
  assert.equal(realpathSync(cli.command.at(-1)), process.env.CODEX_BIN);
  t.diagnostic('codex-cli ' + cli.version + ' ' + cli.command.at(-1));
  vscode.workspace.isTrusted = true;
  return { root, bridge, config, settings, version };
}
