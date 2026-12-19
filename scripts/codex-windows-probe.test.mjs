import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { probeCodexCli } from '../ai-bridge/services/codex/codex-cli-probe.js';
import { loadHost } from './test/load-host.mjs';

test('Codex version probe runs the absolute Windows npm shim and retains its path for chat', t => {
  const shim = String.raw`F:\Users\Test User\AppData\Roaming\npm\codex.cmd`;
  const old = String.raw`C:\Tools\Codex\codex.exe`;
  const platform = Object.getOwnPropertyDescriptor(process, 'platform');
  const calls = [];
  const exec = t.mock.method(childProcess, 'execFileSync', (file, args, options) => {
    if (file === old) return 'codex-cli 0.142.3\r\n';
    calls.push({ file, args, options });
    return 'codex-cli 0.179.0\r\n';
  });
  syncBuiltinESMExports();
  try {
    Object.defineProperty(process, 'platform', { value:'win32' });
    const resolve = () => ({ candidates:[{ command:[old] }, { command:[shim] }] });
    assert.deepEqual(probeCodexCli({ resolve }), { path:shim, versionLine:'codex-cli 0.179.0' });
    assert.equal(calls.length, 1);
    assert.match(calls[0].file, /cmd\.exe$/i);
    assert.deepEqual(calls[0].args, ['/d','/s','/c', `""${shim}" "--version""`]);
    assert.equal(calls[0].options.shell, false);
    assert.equal(calls[0].options.windowsHide, true);
  } finally {
    Object.defineProperty(process, 'platform', platform);
    exec.mock.restore();
    syncBuiltinESMExports();
  }
});

test('Windows catalog discovers redirected APPDATA without PATH and rejects a broken shim',
  { skip:process.platform !== 'win32' && 'requires Windows cmd.exe' }, async t => {
    const home = mkdtempSync(join(tmpdir(), 'codex profile '));
    t.after(() => rmSync(home, { recursive:true, force:true }));
    const appData = join(home, 'relocated profile', 'Roaming');
    mkdirSync(join(appData, 'npm'), {recursive:true});
    const shim = join(appData, 'npm', 'codex.cmd');
    const { probeCodex } = loadHost('src/codexCliIntegrity.ts');
    const probe = overrides => probeCodex(process.cwd(), process.execPath, {
      HOME:home, USERPROFILE:home, APPDATA:appData, LOCALAPPDATA:join(home, 'Local'),
      ProgramFiles:join(home, 'Programs'),
      CODEX_HOME:join(home, '.codex'), CLAUDE_CONFIG_DIR:join(home, '.claude'),
      SystemRoot:process.env.SystemRoot, ComSpec:process.env.ComSpec, PATH:join(process.env.SystemRoot,'System32'),
      ...overrides,
    });
    writeFileSync(shim, '@if "%~1"=="--version" echo codex-cli 0.179.0\r\n');
    assert.deepEqual(await probe(), {status:'ready', version:'0.179.0', command:[shim]});
    const old = join(home, 'old', 'codex.cmd');
    mkdirSync(join(home, 'old'));
    writeFileSync(old, '@if "%~1"=="--version" echo codex-cli 0.142.3\r\n');
    assert.deepEqual(await probe({ CODEX_INSTALL_DIR:join(home, 'old') }), {status:'ready', version:'0.179.0', command:[shim]});
    assert.deepEqual(await probe({ CODEX_BIN:old }), {status:'old', version:'0.142.3', command:[old]});
    const broken = '@echo private-diagnostic\r\n@exit /b 1\r\n';
    writeFileSync(shim, broken);
    assert.deepEqual(await probe(), {status:'failed', command:[shim]});
    assert.equal(readFileSync(shim, 'utf8'), broken);
  });
