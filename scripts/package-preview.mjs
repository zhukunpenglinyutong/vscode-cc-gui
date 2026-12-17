import { execFileSync } from 'node:child_process';
import { constants, copyFileSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import manifest from '../package.json' with { type: 'json' };
import { checkArchiveEntries, versionedVsix } from './vsix.mjs';

const fast = process.argv[2] === '--fast';
const output = process.argv[fast ? 3 : 2] ?? versionedVsix(process.cwd()).next;
if (!/^[a-z0-9][a-z0-9._-]*\.vsix$/i.test(output)) throw new Error('Expected a local VSIX filename');
// COPYFILE_EXCL below still protects against another build finishing during inspection.
if (lstatSync(output, { throwIfNoEntry: false })) throw new Error('Refusing to overwrite ' + output);
const temporary = mkdtempSync('scripts/vsix-');
try {
  // VSCE rejects SVG images in a README. Preserve sponsor links and text without editing the source.
  const readme = readFileSync('README.md', 'utf8')
    // VSCE resolves img src against GitHub HEAD, but leaves source srcset relative to the VSIX.
    .replaceAll('srcset="./docs/images/illustrations/', `srcset="${manifest.repository.url}/raw/HEAD/docs/images/illustrations/`)
    .replace(/<picture>(?:(?!<\/picture>)[\s\S])*?<img src="\.\/docs\/images\/sponsors\/[^"]+\.svg" alt="([^"]+)"[^>]*><\/picture>/g, '$1');
  const input = temporary + '/README.md';
  writeFileSync(input, readme);
  const archive = temporary + '/preview.vsix';
  execFileSync('vsce', ['package', '--readme-path', input, '--out', archive], { stdio: 'inherit' });
  if (fast) {
    const entries = checkArchiveEntries(archive);
    console.log('Checked', entries.length, 'VSIX entries. Fast build skipped tests and runtime verification.');
  } else {
    execFileSync(process.execPath, ['scripts/inspect-vsix.mjs', archive], { stdio: 'inherit' });
  }
  copyFileSync(archive, output, constants.COPYFILE_EXCL);
  console.log('Created', output);
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
