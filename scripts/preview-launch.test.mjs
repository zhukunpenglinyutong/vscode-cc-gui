import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { launchOptions } from './test/launch-options.mjs';
import { repairProfile } from './test/repair-profile.mjs';
import { versionedVsix } from './vsix.mjs';
import manifest from '../package.json' with { type: 'json' };

test('current packaging and its aliases share a single checked build', () => {
  assert.equal(manifest.scripts.package, 'npm run check && node scripts/package-preview.mjs');
  for (const alias of ['center', 'preview']) {
    assert.equal(manifest.scripts['package:' + alias], 'npm run package');
  }
});

test('repeated builds keep earlier packages and the installer selects the highest current build', t => {
  const { root } = repairProfile();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const name = `${manifest.name}-${manifest.version}`;
  assert.equal(versionedVsix(root).next, name + '.vsix');
  writeFileSync(resolve(root, name + '.vsix'), 'original');
  assert.equal(versionedVsix(root).next, name + '-2.vsix');
  for (const suffix of ['-9', '-10', '-11-review', '.1-12']) {
    writeFileSync(resolve(root, name + suffix + '.vsix'), 'fixture');
  }
  symlinkSync(name + '.vsix', resolve(root, name + '-20.vsix'));
  assert.equal(versionedVsix(root).next, name + '-11.vsix');
  assert.equal(launchOptions(['--center'], root).vsix, resolve(root, name + '-10.vsix'));
  assert.equal(readFileSync(resolve(root, name + '.vsix'), 'utf8'), 'original');
});

test('preview launch targets an explicit Code installation and preserves install-only for both SDK profiles', () => {
  for (const flags of [[], ['--legacy']]) {
    const code = resolve('VS Code 1.85.app/Contents/Resources/app/bin/code');
    const options = launchOptions(['--preview', '--install-only', '--code', code, ...flags]);
    assert.equal(options.code, code);
    assert.equal(options.installOnly, true);
    assert.equal(options.legacy, !!flags.length);
    assert.equal(options.vsix, resolve('ccgui-phase-c-preview.vsix'));
  }
  assert.equal(launchOptions(['--sessions']).vsix, resolve('ccgui-phase-b.vsix'));
  assert.equal(launchOptions([]).vsix, resolve('ccgui-repair.vsix'));
  assert.throws(() => launchOptions(['--preview', '--instal-only']));
  assert.throws(() => launchOptions(['--preview', '--code=relative']));
  assert.throws(() => launchOptions(['--preview', '--sessions']));
});

test('phase D installation cannot silently select the phase C or B package', () => {
  for (const flags of [[], ['--legacy']]) {
    const options = launchOptions(['--codex', '--install-only', ...flags]);
    assert.ok(options.preview && options.codex && options.installOnly);
    assert.equal(options.legacy, !!flags.length);
    assert.equal(options.vsix, resolve('ccgui-phase-d-preview.vsix'));
  }
  for (const other of ['--preview', '--sessions']) assert.throws(() => launchOptions(['--codex', other]));
});

test('phase E selects the history VSIX exclusively for both offline capability sets', () => {
  assert.ok(manifest.activationEvents.includes('onWebviewPanel:ccGui.chatTab'));
  assert.equal(manifest.scripts['try:history'], 'node scripts/try-repair.mjs --history');
  assert.equal(manifest.scripts['package:history'], 'npm run package -- ccgui-phase-e-preview.vsix');
  for (const flags of [[], ['--legacy']]) {
    const options = launchOptions(['--history', '--install-only', ...flags]);
    assert.ok(options.preview && options.codex && options.history && options.installOnly);
    assert.equal(options.legacy, !!flags.length);
    assert.equal(options.vsix, resolve('ccgui-phase-e-preview.vsix'));
  }
  for (const other of ['--codex', '--preview', '--sessions']) assert.throws(() => launchOptions(['--history', other]));
});

test('an explicit filename never replaces an existing package before invoking VSCE', t => {
  const { root: cwd, env } = repairProfile();
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const script = fileURLToPath(new URL('./package-preview.mjs', import.meta.url));
  for (const output of ['ccgui-phase-d-preview.vsix', 'ccgui-phase-e-preview.vsix']) {
    const existing = resolve(cwd, output);
    writeFileSync(existing, 'original');
    const result = spawnSync(process.execPath, [script, output], { cwd, env, encoding: 'utf8' });
    assert.notEqual(result.status, 0);
    assert.ok(result.stderr.includes('Refusing to overwrite ' + output));
    assert.equal(readFileSync(existing, 'utf8'), 'original');
  }
});

test('F offline profile selects the independent VSIX and never mixes profile flags', () => {
  for (const flags of [[], ['--legacy']]) {
    const options = launchOptions(['--cli','--install-only',...flags]);
    assert.equal(options.vsix,resolve('ccgui-phase-f-preview.vsix'));
    assert.ok(options.cli && options.history && options.codex && options.preview && options.installOnly);
    assert.equal(options.legacy,!!flags.length);
  }
  for (const other of ['--history','--codex','--preview','--sessions']) {
    assert.throws(() => launchOptions(['--cli',other]));
  }
});
