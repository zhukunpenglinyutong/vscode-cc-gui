// Developer-only macOS smoke profile. Use the installed VSIX, never the development checkout.
import { execFileSync } from 'node:child_process';
import { accessSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { sessionProfile } from './test/session-profile.mjs';
import { repairProfile } from './test/repair-profile.mjs';

const code = '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code';
const preview = process.argv.includes('--preview');
const legacy = process.argv.includes('--legacy');
const sessions = process.argv.includes('--sessions');
const vsix = resolve(preview ? 'ccgui-phase-c-preview.vsix' : sessions ? 'ccgui-phase-b.vsix' : 'ccgui-repair.vsix');
accessSync(code);
accessSync(vsix);
const { root, env, history, codeArgs } = preview || sessions ? sessionProfile({ preview, legacy }) : repairProfile();
if (preview) console.log('Offline Claude', env.CCGUI_OFFLINE_PREVIEW, '— quick / hold / approve / approve ask / approve plan / crash. No real tools or accounts.');
else if (sessions) console.log('Phase B offline profile. Only Claude and Codex are simulated. Do not install SDK updates or import credentials.');
console.log('CCGUI test profile', root);
console.log('Test sessions (P target, Q target, P reference)', ...history);
const cwd = join(root, 'P');
const options = { cwd, env, stdio: 'inherit' };
execFileSync('git', ['init', '-q'], options);
execFileSync('git', ['add', 'one.js', 'two.js', 'three.js'], options);
execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture'], options);
execFileSync(code, [...codeArgs, '--install-extension', vsix], options);
if (!process.argv.includes('--install-only')) {
  execFileSync(code, [...codeArgs, '--new-window', '--skip-welcome', '--skip-release-notes', cwd], options);
}
