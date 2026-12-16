import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export function launchOptions(args) {
  const { values } = parseArgs({ args, options: {
    codex: { type: 'boolean', default: false },
    preview: { type: 'boolean', default: false },
    sessions: { type: 'boolean', default: false },
    legacy: { type: 'boolean', default: false },
    'install-only': { type: 'boolean', default: false },
    code: { type: 'string', default: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' },
  } });
  const { codex, sessions, legacy, code } = values;
  const preview = values.preview || codex;
  if (!isAbsolute(code)) throw new Error('Use an absolute path to the VS Code CLI.');
  if ((values.preview && codex) || (preview && sessions) || (legacy && !preview)) throw new Error('Choose a single test profile.');
  const vsix = resolve(codex ? 'ccgui-phase-d-preview.vsix' : preview ? 'ccgui-phase-c-preview.vsix' : sessions ? 'ccgui-phase-b.vsix' : 'ccgui-repair.vsix');
  return { codex, preview, sessions, legacy, code, vsix, installOnly: values['install-only'] };
}
