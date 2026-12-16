// Developer-only macOS smoke profile. Use the installed VSIX, never the development checkout.
import { execFileSync } from 'node:child_process';
import { accessSync } from 'node:fs';
import { join } from 'node:path';
import { launchOptions } from './test/launch-options.mjs';
import { sessionProfile } from './test/session-profile.mjs';
import { repairProfile } from './test/repair-profile.mjs';

const { code, codex, preview, sessions, legacy, vsix, installOnly } = launchOptions(process.argv.slice(2));
accessSync(code);
accessSync(vsix);
const { root, env, history, codeArgs } = preview || sessions ? sessionProfile({ preview, legacy }) : repairProfile();
if (codex) console.log('Offline Codex', env.CCGUI_OFFLINE_PREVIEW, '— quick / hold / approve / ask / async / demo-plan / demo-edit / crash.');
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
if (!installOnly) {
  execFileSync(code, [...codeArgs, '--new-window', '--skip-welcome', '--skip-release-notes', cwd], options);
}
