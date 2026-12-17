import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export function launchOptions(args) {
  const { values } = parseArgs({ args, options: {
    cli: { type: 'boolean', default: false },
    history: { type: 'boolean', default: false },
    codex: { type: 'boolean', default: false },
    preview: { type: 'boolean', default: false },
    sessions: { type: 'boolean', default: false },
    legacy: { type: 'boolean', default: false },
    'install-only': { type: 'boolean', default: false },
    code: { type: 'string', default: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' },
  } });
  const { cli, sessions, legacy, code } = values;
  const history = values.history || cli;
  const codex = values.codex || history;
  const preview = values.preview || codex;
  if (!isAbsolute(code)) throw new Error('Use an absolute path to the VS Code CLI.');
  if ([cli, values.history, values.codex, values.preview, sessions].filter(Boolean).length > 1 || (legacy && !preview)) throw new Error('Choose a single test profile.');
  const vsix = resolve(cli ? 'ccgui-phase-f-preview.vsix' : history ? 'ccgui-phase-e-preview.vsix'
    : codex ? 'ccgui-phase-d-preview.vsix' : preview ? 'ccgui-phase-c-preview.vsix'
    : sessions ? 'ccgui-phase-b.vsix' : 'ccgui-repair.vsix');
  return { cli, history, codex, preview, sessions, legacy, code, vsix, installOnly: values['install-only'] };
}
