// Developer-only macOS smoke profile. Use the installed VSIX, never the development checkout.
import { execFileSync, spawn } from 'node:child_process';
import { accessSync } from 'node:fs';
import { prepareProject } from './test/history-profile.mjs';
import { launchOptions } from './test/launch-options.mjs';
import { sessionProfile } from './test/session-profile.mjs';
import { repairProfile } from './test/repair-profile.mjs';

const { center, settings, cli, code, history: phaseE, codex, preview, sessions, legacy, vsix, installOnly } = launchOptions(process.argv.slice(2));
accessSync(code);
accessSync(vsix);
const profile = preview || sessions ? sessionProfile({ preview, legacy }) : repairProfile();
const { root, env, history, codeArgs } = profile;
const cwd = prepareProject(profile, phaseE);
if (cli) {
  const { installCliF } = await import('./test/cli-f.mjs');
  Object.assign(env, installCliF(env.HOME, cwd, legacy), { CCGUI_OFFLINE_CODEX_LATEST: '0.177.4' });
  console.log('Phase F · synthetic CLI fixtures only. Keep this terminal open for the loopback DSH host.');
  console.log('agy', env.CCGUI_AGY_VERSION, '· MiniMax', env.MINIMAX_BIN);
}
if (settings) {
  const { seedSettings } = await import('./test/settings-profile.mjs');
  seedSettings(env.HOME, cwd, center);
  if (center) console.log('G+ · offline settings center. Demo prompt, agent and skill. SDK changes are disabled.');
  console.log('Phase G · offline usage 298 tokens, Claude 130 in / 25 out. Test imports from P only.');
}
if (phaseE) {
  console.log('Phase E · 72 turns each: phase-e-claude / phase-e-codex. Compare 42 and 43.');
  console.log('Use P/review.md for review and P/one.png or P/two.png for attachments.');
  console.log('Create an empty P/delay-history to delay Codex E history by 8s. Remove it before retrying.');
  console.log('P-worktree shares the synthetic Git remote. Q is unrelated.');
}
if (codex) console.log('Offline Codex', env.CCGUI_OFFLINE_PREVIEW, '— quick / hold / approve / ask / async / demo-plan / demo-edit / crash.');
if (preview) console.log('Offline Claude', env.CCGUI_OFFLINE_PREVIEW, '— quick / hold / approve / approve ask / approve plan / crash. No real tools or accounts.');
else if (sessions) console.log('Phase B offline profile. Only Claude and Codex are simulated. Do not install SDK updates or import credentials.');
console.log('CCGUI test profile', root);
console.log('Test sessions (P target, Q target, P reference)', ...history);
const options = { cwd, env, stdio: 'inherit' };
execFileSync(code, [...codeArgs, '--install-extension', vsix], options);
if (!installOnly && cli) {
  const { startDshF } = await import('./test/cli-f.mjs');
  const close = await startDshF(env.HOME, cwd);
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(code, [...codeArgs, '--new-window', '--wait', '--skip-welcome', '--skip-release-notes', cwd], options);
      child.once('error', reject);
      child.once('close', status => status === 0 ? resolve() : reject(new Error('Test window exited with ' + status)));
    });
  } finally {
    await close();
  }
} else if (!installOnly) {
  execFileSync(code, [...codeArgs, '--new-window', '--skip-welcome', '--skip-release-notes', cwd], options);
}
