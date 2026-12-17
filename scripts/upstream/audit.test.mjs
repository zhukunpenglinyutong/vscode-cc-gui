import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('audit.mjs', import.meta.url));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
function save(root, files) {
  for (const [name, text] of Object.entries(files)) {
    const path = join(root, name);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org',
    '-c', 'commit.gpgSign=false', 'commit', '-qm', 'fixture');
  return git(root, 'rev-parse', 'HEAD');
}

test('compare pinned releases across two repositories without checking them out', t => {
  const root = mkdtempSync(join(tmpdir(), 'ccgui test '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const jb = join(root, 'up stream');
  const vs = join(root, 'vs');
  for (const dir of [jb, vs]) git(root, 'init', '-q', dir);
  const java = 'src/main/java/com/github/claudecodegui/handler/';
  const base = save(jb, {
    'webview/a': 'original', 'webview/same': 'common', 'ai-bridge/old': 'original',
    [java + 'AHandler.java']: 'String[] SUPPORTED_TYPES = {"shared", "old"};',
  });
  git(jb, 'tag', '--no-sign', '0.5.6');
  git(jb, 'rm', 'ai-bridge/old');
  const target = save(jb, {
    'webview/a': 'new', 'webview/new file': 'new', 'ai-bridge/x': 'jb',
    [java + 'AHandler.java']: 'String[] SUPPORTED_TYPES = {"shared", /* "ignored" */ "new"};',
    [java + 'BHandler.java']: 'String DISPATCH_TYPE = "extra"; String[] getSupportedTypes() { return new String[]{DISPATCH_TYPE, "direct"}; }',
    [java + 'CodexNativeDataHandler.java']: 'METHODS = Map.of("codex_native_x", "codex.x");',
  });
  git(jb, 'tag', '--no-sign', 'v0.7');
  const local = save(vs, {
    'webview/a': 'adapted', 'webview/same': 'common', 'ai-bridge/local': 'vs',
    'ai-bridge/x': 'vs', 'ai-bridge/old': 'original',
    'src/bridge/handlers/AHandler.ts': "const SET_EVENT='vs_only'; readonly supportedEvents=['shared', SET_EVENT] as const;",
  });
  writeFileSync(join(vs, 'webview/a'), 'new');
  const run = (...args) => spawnSync(process.execPath, [script, jb, ...args], { cwd: vs, encoding: 'utf8' });
  const result = run('refs/tags/0.5.6', 'refs/tags/v0.7');
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.refs, { base, target, local });
  assert.deepEqual(report.paths.webview, {
    same: ['webview/same'], localOnly: [], upstreamOnly: ['webview/new file'], diverged: ['webview/a'],
  });
  assert.deepEqual(report.paths['ai-bridge'], {
    same: [], localOnly: ['ai-bridge/local'], upstreamOnly: ['ai-bridge/old'], diverged: ['ai-bridge/x'],
  });
  assert.deepEqual(report.events.shared, ['shared']);
  assert.deepEqual(report.events.introduced, ['codex_native_x', 'direct', 'extra', 'new']);
  assert.deepEqual(report.events.retired, ['old']);
  assert.deepEqual(Object.keys(report.events.vscodeOnly), ['vs_only']);
  assert.deepEqual(Object.keys(report.events.jetbrainsOnly), report.events.introduced);
  assert.equal(git(vs, 'status', '--porcelain'), 'M webview/a');
  assert.equal(git(jb, 'status', '--porcelain'), '');
  assert.notEqual(run(target, base).status, 0);
  assert.notEqual(run('--help', target).status, 0);
  const newer = save(jb, {
    [java + 'CHandler.java']: 'String[] getSupportedTypes() { return dynamicallyBuilt(); }',
  });
  assert.match(run(target, newer).stderr, /Review new event syntax.*CHandler/);
});

test('expand committed chat preference events without evaluating TypeScript or accepting unknown spreads', t => {
  const root = mkdtempSync(join(tmpdir(), 'ccgui-event-audit-'));
  t.after(() => rmSync(root, { recursive:true, force:true }));
  git(root, 'init', '-q');
  const source = 'src/bridge/chatPreferences.ts';
  const fields = `export const notificationFields = { notice: 'enabled', } as const;
    export const chatPreferenceEvents = ['set_chat_zoom',
      ...Object.keys(notificationFields).flatMap(key => ['set_' + key, 'get_' + key]),];`;
  const valid = save(root, {
    'webview/a':'sample','ai-bridge/b':'sample',
    'src/main/java/com/github/claudecodegui/handler/TestHandler.java':'String[] SUPPORTED_TYPES={"get_notice"};',
    'src/bridge/handlers/SettingsHandler.ts':"import { chatPreferenceEvents } from '../chatPreferences'; readonly supportedEvents = [...chatPreferenceEvents, 'ordinary'];",
    [source]:fields,
  });
  const run = ref => spawnSync(process.execPath,[script,root,valid,valid,ref],{cwd:root,encoding:'utf8'});
  const unsupported = save(root,{[source]:fields.replace('Object.keys(notificationFields)','unsafe()')});
  const result = run(valid);
  assert.equal(result.status,0,result.stderr);
  const { events } = JSON.parse(result.stdout);
  assert.deepEqual(events.shared,['get_notice']);
  assert.deepEqual(Object.keys(events.vscodeOnly),['ordinary','set_chat_zoom','set_notice']);
  assert.match(run(unsupported).stderr,/Review new event syntax/);
});
