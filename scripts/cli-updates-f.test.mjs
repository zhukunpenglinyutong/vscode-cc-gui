import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { loadHost } from './test/load-host.mjs';
import { installCliF } from './test/cli-f.mjs';
import { activatePreview, openPage, waitFor } from './test/runtime-c-host.mjs';

const check = { id: 'codex', manual: true, requestId: 'check' };
const install = { id: 'codex', requestId: 'install', currentVersion: '0.163.0', latestVersion: '0.177.4' };
const replies = (page, name = 'onCliUpdateInstall') => page.messages.filter(m => m.name === name).map(m => JSON.parse(m.args[0]));

async function codex(bridge) {
  const page = openPage(bridge);
  await page.reload();
  assert.equal(await page.send('create_new_session', { provider: 'codex', transitionToken: 'new' }), true);
  return page;
}

// Match pageBootstrap's sendToJava. The update check has an application-level
// id but does not use the request/receipt channel required by installation.
function sendWithoutReceipt(bridge, page, event, data) {
  const revision = page.messages.findLast(message => message.type === 'binding_changed')?.revision;
  return bridge.handleWebviewMessage({
    type: 'bridge', epoch: 1, revision, payload: event + ':' + JSON.stringify(data),
  }, page.binding().webview);
}

test('F6 preview uses the offline catalog for automatic checks and bypasses cache on manual refresh', async t => {
  const { bridge, vscode, env } = activatePreview(t, process.env.CCGUI_PACKAGED, false, installCliF);
  assert.equal(env.CCGUI_OFFLINE, '1');
  vscode.workspace.isTrusted = true;
  const page = await codex(bridge);
  const original = readFileSync(env.CODEX_BIN);
  async function query(requestId, manual) {
    await sendWithoutReceipt(bridge, page, 'check_cli_update', { id: 'codex', requestId, manual });
    const reply = replies(page, 'onCliUpdateCheck').at(-1);
    assert.equal(reply.requestId, requestId);
    return reply.result;
  }
  process.env.CCGUI_OFFLINE_CODEX_LATEST = install.latestVersion;
  const offer = await query('auto', false);
  assert.equal(offer.homebrew, false);
  assert.equal(offer.updateAvailable, true);
  process.env.CCGUI_OFFLINE_CODEX_LATEST = install.currentVersion;
  assert.deepEqual(await query('cached', false), offer);
  assert.deepEqual(await query('manual', true), { currentVersion: install.currentVersion,
    latestVersion: install.currentVersion, updateAvailable: false, homebrew: false });
  delete process.env.CCGUI_OFFLINE_CODEX_LATEST;
  assert.equal(await query('unavailable', true), null);
  assert.equal(await page.send('install_cli_update', install), false);
  assert.deepEqual(readFileSync(env.CODEX_BIN), original);
  assert.deepEqual(replies(page), []);
});

test('F6 isolated preview refuses a CLI escaping the synthetic HOME before probing', async t => {
  const { bridge, vscode, env, root } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = await codex(bridge);
  const outside = join(root, 'Q', 'codex');
  const marker = join(root, 'Q', 'ran');
  const link = join(env.HOME, 'escaped-codex');
  writeFileSync(outside, '#!/bin/sh\ntouch "' + marker + '"\necho codex-cli 0.163.0\n', { mode: 0o700 });
  if (process.platform !== 'win32') symlinkSync(outside, link);
  process.env.CODEX_BIN = process.platform === 'win32' ? outside : link;
  process.env.CCGUI_OFFLINE_CODEX_LATEST = install.latestVersion;
  assert.equal(await page.send('check_cli_update', check), false);
  assert.equal(replies(page, 'onCliUpdateCheck').at(-1).result, null);
  assert.equal(existsSync(marker), false);
  assert.equal(await page.send('install_cli_update', install), false);
});

test('F6 offline preview uses the daemon probe, only offers instructions and rejects injected commands', async t => {
  const { bridge, vscode, env } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  process.env.CCGUI_OFFLINE_CODEX_LATEST = install.latestVersion;
  const p = await codex(bridge);
  const q = await codex(bridge);
  const original = readFileSync(env.CODEX_BIN);
  assert.ok(await p.send('check_cli_update', check));
  assert.deepEqual(replies(p, 'onCliUpdateCheck').at(-1), { id: 'codex', requestId: 'check',
    result: { currentVersion: '0.163.0', latestVersion: '0.177.4', homebrew: false, updateAvailable: true } });
  assert.equal(await q.send('install_cli_update', install), false);
  assert.equal(await p.send('install_cli_update', install), false);
  assert.equal(await p.send('check_cli_update', { ...check, id: 'gemini' }), false);
  assert.equal(await p.send('check_cli_update', { ...check, command: 'brew install bad' }), false);
  assert.deepEqual(replies(q, 'onCliUpdateCheck'), []);
  writeFileSync(env.CODEX_BIN, '#!/bin/sh\necho codex-cli 0.163.0-rc.2\n');
  assert.equal(await p.send('check_cli_update', check), false);
  assert.equal(replies(p, 'onCliUpdateCheck').at(-1).result, null);
  writeFileSync(env.CODEX_BIN, original);
  vscode.workspace.isTrusted = false;
  assert.equal(await p.send('check_cli_update', check), false);
  assert.equal(replies(p, 'onCliUpdateCheck').at(-1).result, null);
  assert.deepEqual(readFileSync(env.CODEX_BIN), original);
});

test('F6 fixed package names, stable releases and bounded version cache', async () => {
  const { CliUpdateService } = loadHost('src/bridge/services/CliUpdateService.ts');
  let version = '1.0.2', latest = '1.0.10';
  const queried = [];
  const service = new CliUpdateService(async () => ({ version }), undefined, async name => {
    queried.push(name);
    return latest;
  });
  for (const id of ['kimi', 'grok', 'gemini', 'zcode', 'unknown']) assert.equal(await service.check(id, true), undefined);
  assert.deepEqual(queried, []);
  assert.equal((await service.check('opencode', false)).result.updateAvailable, true);
  version = '1.0.11';
  assert.equal((await service.check('opencode', false)).result.updateAvailable, false);
  assert.deepEqual(queried, ['opencode-ai']);
  version = '2.0.1';
  latest = '2.0.2-rc.3';
  for (const id of ['kimi', 'omp', 'pi', 'dsh', 'minimax', 'codex']) {
    assert.equal((await service.check(id, false)).result.updateAvailable, false);
  }
  assert.deepEqual(queried.slice(1), ['@moonshot-ai/kimi-code', '@oh-my-pi/pi-coding-agent',
    '@earendil-works/pi-coding-agent', '@deepseek-ai/dsh', '@minimax-ai/code', '@openai/codex']);
  latest = '3.2.1\nextra';
  assert.equal(await service.check('codex', true), undefined);
  latest = '3.2.1';
  assert.equal(await service.check('codex', false), undefined);
  assert.equal((await service.check('codex', true)).result.updateAvailable, true);
});

async function fakeBrew(t, action) {
  const { bridge, vscode, root } = activatePreview(t, process.env.CCGUI_PACKAGED);
  vscode.workspace.isTrusted = true;
  const page = await codex(bridge);
  const prefix = join(root, 'home', 'local 目录');
  const file = name => join(prefix, name);
  for (const version of [install.currentVersion, install.latestVersion]) {
    const dir = file('Caskroom/codex/' + version);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'codex'), '#!/bin/sh\necho codex-cli ' + version + '\n', { mode: 0o700 });
  }
  mkdirSync(file('bin'));
  const link = file('bin/codex');
  symlinkSync(file('Caskroom/codex/0.163.0/codex'), link);
  assert.ok(realpathSync(link).startsWith(root + '/'));
  writeFileSync(file('action'), action);
  writeFileSync(file('bin/brew'), `#!/bin/sh
set -eu
test "$HOMEBREW_NO_AUTO_UPDATE" = 1 && test "$HOMEBREW_NO_ANALYTICS" = 1 || exit 1
echo "$@" >> calls
case "$1" in
  outdated) exit 1 ;;
  info)
    echo '{"casks":[{"tap":"homebrew/cask","token":"codex","version":"0.177.4","installed":"0.163.0"}]}'
    ;;
  fetch)
    test "$(cat action)" != fetch-fails || exit 3
    if test "$(cat action)" = swap-link; then ln -sf "$PWD/bin/brew" bin/codex; fi
    ;;
  upgrade)
    test "$(cat action)" != fails || { echo PRIVATE_ERROR >&2; exit 2; }
    if test "$(cat action)" = ok; then ln -sf "$PWD/Caskroom/codex/0.177.4/codex" bin/codex; fi
    ;;
  *) exit 99 ;;
esac
`, { mode: 0o700 });
  process.env.CODEX_BIN = link;
  // Only replace the Homebrew boundary. The real probe, dispatcher, offer
  // ownership, confirmation and verification code all run in this extension.
  const { CodexHomebrew } = loadHost('src/bridge/services/CodexHomebrew.ts');
  bridge._cliUpdates.service.brew = new CodexHomebrew([prefix]);
  let confirms = 0;
  vscode.window.showWarningMessage = async (message, options, choice) => {
    assert.match(message, /Homebrew/);
    assert.equal(options.modal, true);
    assert.ok(options.detail.includes(prefix));
    confirms++;
    if (action !== 'deny') return choice;
  };
  assert.ok(await page.send('check_cli_update', check));
  assert.equal(replies(page, 'onCliUpdateCheck').at(-1).result.homebrew, true);
  const calls = () => readFileSync(file('calls'), 'utf8').trim().split('\n');
  const status = () => replies(page).at(-1)?.status;
  return { bridge, vscode, page, calls, status, link, confirms: () => confirms };
}

const mac = { skip: process.platform === 'win32' && 'Homebrew uses Unix executables and symbolic links' };

test('F6 an expired native confirmation cannot start the installer even when approved later', mac, async t => {
  const { page, vscode, status, calls, link } = await fakeBrew(t, 'ok');
  const before = realpathSync(link);
  let approve;
  vscode.window.showWarningMessage = (_message, _options, choice) =>
    new Promise(resolve => { approve = () => resolve(choice); });
  assert.ok(await page.send('install_cli_update', install));
  assert.equal(typeof approve, 'function');
  const now = Date.now;
  const clock = t.mock.method(Date, 'now', () => now() + 65_000);
  try {
    await waitFor('expired confirmation', () => status() === 'cancelled');
  } finally {
    clock.mock.restore();
  }
  approve();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(replies(page).map(m => m.status), ['cancelled']);
  assert.equal(realpathSync(link), before);
  assert.deepEqual(calls(), ['outdated --cask codex', 'info --json=v2 --cask codex']);
});

for (const [action, expected] of [['deny', 'cancelled'], ['fetch-fails', 'failed'], ['fails', 'failed'],
  ['unchanged', 'failed'], ['swap-link', 'changed']]) {
  test('F6 synthetic brew ' + action + ' never reports a successful installation', mac, async t => {
    const { page, status, calls, link, confirms } = await fakeBrew(t, action);
    const original = realpathSync(link);
    assert.ok(await page.send('install_cli_update', install));
    await waitFor('terminal status', () => status() === expected);
    assert.equal(confirms(), 1);
    assert.equal(replies(page).some(item => item.status === 'updated'), false);
    assert.doesNotMatch(JSON.stringify(page.messages), /PRIVATE_ERROR/);
    if (action !== 'swap-link') assert.equal(realpathSync(link), original);
    assert.equal(calls().includes('upgrade --cask codex'), ['fails', 'unchanged'].includes(action));
    if (action === 'deny') assert.equal(calls().includes('fetch --cask codex'), false);
  });
}

test('F6 changing the executable, provider, page or request cannot authorize a Homebrew write', mac, async t => {
  const { page, bridge, calls, link, confirms } = await fakeBrew(t, 'ok');
  const q = await codex(bridge);
  assert.equal(await q.send('install_cli_update', install), false);
  for (const extra of [{ path: link }, { command: 'bad' }, { id: 'pi' }, { latestVersion: '0.200.0' }]) {
    assert.equal(await page.send('install_cli_update', { ...install, ...extra }), false);
  }
  assert.equal(confirms(), 0);
  unlinkSync(link);
  assert.equal(existsSync(link), false);
  assert.ok(await page.send('install_cli_update', install));
  await waitFor('missing source', () => replies(page).at(-1)?.status === 'changed');
  await page.reload();
  assert.equal(await page.send('install_cli_update', install), false);
  assert.deepEqual(calls(), ['outdated --cask codex', 'info --json=v2 --cask codex']);
  assert.deepEqual(replies(q), []);
});

test('F6 waits for a second page to finish and verifies the actual post-upgrade CLI exactly once', mac, async t => {
  const { page, bridge, status, calls, link, confirms } = await fakeBrew(t, 'ok');
  const q = await codex(bridge);
  bridge._sessions.track('hold', 'send_message', q.binding(), {});
  assert.ok(await page.send('install_cli_update', install));
  await waitFor('confirmation', () => confirms() === 1);
  assert.equal(await page.send('install_cli_update', install), false);
  assert.equal(calls().length, 2);
  bridge._sessions.finish('hold');
  await waitFor('updated', () => status() === 'updated');
  assert.deepEqual(replies(page).map(m => m.status), ['installing', 'verifying', 'updated']);
  assert.equal(replies(page).at(-1).version, '0.177.4');
  assert.equal(calls().filter(cmd => cmd === 'upgrade --cask codex').length, 1);
  assert.match(realpathSync(link), /0\.177\.4\/codex$/);
  assert.deepEqual(replies(q), []);
});

test('F6 preview rejects unconfirmed installs and does not swap if another turn starts during fetch', mac, async t => {
  const { page, bridge, status, calls, link, confirms } = await fakeBrew(t, 'ok');
  const q = await codex(bridge);
  const before = realpathSync(link);
  await sendWithoutReceipt(bridge, page, 'install_cli_update', install);
  assert.equal(confirms(), 0);
  assert.deepEqual(replies(page), []);
  const brew = bridge._cliUpdates.service.brew;
  const fetch = brew.fetch.bind(brew);
  brew.fetch = async (...args) => {
    await fetch(...args);
    bridge._sessions.track('started-during-fetch', 'send_message', q.binding(), {});
  };
  assert.ok(await page.send('install_cli_update', install));
  await waitFor('new active turn', () => status() === 'busy');
  assert.equal(calls().includes('fetch --cask codex'), true);
  assert.equal(calls().includes('upgrade --cask codex'), false);
  assert.deepEqual(replies(page).map(m => m.status), ['installing', 'busy']);
  assert.equal(realpathSync(link), before);
  assert.deepEqual(q.active(), ['started-during-fetch']);
  bridge._sessions.finish('started-during-fetch');
});
