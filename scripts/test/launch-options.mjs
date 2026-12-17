import { isAbsolute, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { versionedVsix } from '../vsix.mjs';

export function launchOptions(args, directory = process.cwd()) {
  const { values } = parseArgs({ args, options: {
    center: { type: 'boolean', default: false },
    settings: { type: 'boolean', default: false },
    cli: { type: 'boolean', default: false },
    history: { type: 'boolean', default: false },
    codex: { type: 'boolean', default: false },
    preview: { type: 'boolean', default: false },
    sessions: { type: 'boolean', default: false },
    legacy: { type: 'boolean', default: false },
    'install-only': { type: 'boolean', default: false },
    code: { type: 'string', default: '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' },
  } });
  const { center, sessions, legacy, code } = values;
  const settings = values.settings || center;
  const cli = values.cli || settings;
  const history = values.history || cli;
  const codex = values.codex || history;
  const preview = values.preview || codex;
  if (!isAbsolute(code)) throw new Error('Use an absolute path to the VS Code CLI.');
  if ([center, values.settings, values.cli, values.history, values.codex, values.preview, sessions].filter(Boolean).length > 1 || (legacy && !preview)) throw new Error('Choose a single test profile.');
  const filename = center ? versionedVsix(directory).latest : settings ? 'ccgui-phase-g-preview.vsix' : cli ? 'ccgui-phase-f-preview.vsix' : history ? 'ccgui-phase-e-preview.vsix'
    : codex ? 'ccgui-phase-d-preview.vsix' : preview ? 'ccgui-phase-c-preview.vsix'
    : sessions ? 'ccgui-phase-b.vsix' : 'ccgui-repair.vsix';
  if (!filename) throw new Error('No VSIX for the current version. Run npm run package first.');
  const vsix = resolve(directory, filename);
  return { center, settings, cli, history, codex, preview, sessions, legacy, code, vsix, installOnly: values['install-only'] };
}
