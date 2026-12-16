import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export function launchOptions(args) {
  const { values } = parseArgs({ args, options: {
    preview: { type: 'boolean', default: false },
    sessions: { type: 'boolean', default: false },
    legacy: { type: 'boolean', default: false },
    'install-only': { type: 'boolean', default: false },
    code: { type: 'string', default: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' },
  } });
  const { preview, sessions, legacy, code } = values;
  if (!isAbsolute(code)) throw new Error('Use an absolute path to the VS Code CLI.');
  if ((preview && sessions) || (legacy && !preview)) throw new Error('Choose a single test profile.');
  const vsix = resolve(preview ? 'ccgui-phase-c-preview.vsix' : sessions ? 'ccgui-phase-b.vsix' : 'ccgui-repair.vsix');
  return { preview, sessions, legacy, code, vsix, installOnly: values['install-only'] };
}
