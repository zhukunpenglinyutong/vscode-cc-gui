import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// VSCE rejects SVG images in a README. Preserve the sponsor links and text in
// the package without modifying the repository's light/dark logo presentation.
const output = process.argv[2] || 'ccgui-phase-d-preview.vsix';
if (!/^[a-z0-9][a-z0-9._-]*\.vsix$/i.test(output)) throw new Error('Expected a local VSIX filename');
// COPYFILE_EXCL below still protects against another build finishing during inspection.
if (lstatSync(output, { throwIfNoEntry: false })) throw new Error('Refusing to overwrite ' + output);
const temporary = mkdtempSync('scripts/vsix-');
try {
  const readme = readFileSync('README.md', 'utf8')
    .replace(/<picture>(?:(?!<\/picture>)[\s\S])*?<img src="\.\/docs\/images\/sponsors\/[^"]+\.svg" alt="([^"]+)"[^>]*><\/picture>/g, '$1');
  const input = temporary + '/README.md';
  writeFileSync(input, readme);
  const archive = temporary + '/preview.vsix';
  execFileSync('vsce', ['package', '--readme-path', input, '--out', archive], { stdio: 'inherit' });
  execFileSync(process.execPath, ['scripts/inspect-vsix.mjs', archive], { stdio: 'inherit' });
  copyFileSync(archive, output, constants.COPYFILE_EXCL);
  console.log('Created', output);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
