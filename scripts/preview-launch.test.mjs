import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { launchOptions } from './test/launch-options.mjs';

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
