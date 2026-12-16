import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

// VSCE rejects SVG images in a README. Preserve the sponsor links and text in
// the package without modifying the repository's light/dark logo presentation.
const output = process.argv.includes('--sessions') ? 'ccgui-phase-b.vsix' : 'ccgui-repair.vsix';
const temporary = mkdtempSync('scripts/vsix-');
try {
  const readme = readFileSync('README.md', 'utf8')
    .replace(/<picture>(?:(?!<\/picture>)[\s\S])*?<img src="\.\/docs\/images\/sponsors\/[^"]+\.svg" alt="([^"]+)"[^>]*><\/picture>/g, '$1');
  const input = temporary + '/README.md';
  writeFileSync(input, readme);
  execFileSync('vsce', ['package', '--readme-path', input, '--out', output], { stdio: 'inherit' });
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
