// Developer-only macOS smoke profile. Use the installed VSIX, never the development checkout.
import { execFileSync } from 'node:child_process';
import { accessSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { repairProfile } from './test/repair-profile.mjs';

const code = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
const vsix = resolve('ccgui-repair.vsix');
accessSync(code);
accessSync(vsix);
const { root, env, history } = repairProfile();
console.log('CCGUI test profile', root);
console.log('Test sessions (P target, Q target, P reference)', ...history);
const cwd = join(root, 'P');
const options = { cwd, env, stdio: 'inherit' };
execFileSync('git', ['init', '-q'], options);
execFileSync('git', ['add', 'one.js', 'two.js', 'three.js'], options);
execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture'], options);
const profile = ['--user-data-dir', join(root, 'data'), '--extensions-dir', join(root, 'extensions')];
execFileSync(code, [...profile, '--install-extension', vsix], options);
if (!process.argv.includes('--install-only')) {
  execFileSync(code, [...profile, '--new-window', '--skip-welcome', '--skip-release-notes', cwd], options);
}
