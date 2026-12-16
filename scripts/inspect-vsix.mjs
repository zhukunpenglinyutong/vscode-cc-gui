// Inspect only the locally built package. Run from the extracted tree so that
// resolving a missing runtime module cannot use the checkout's node_modules.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { checkEntries } from './vsix.mjs';

const archive = resolve(process.argv[2]);
const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split(/\r?\n/);
checkEntries(entries);

function smokeTest(root) {
  const home = join(root, 'home');
  mkdirSync(home);
  const cwd = join(root, 'extension');
  const env = {
    PATH: process.env.PATH, HOME: home, USERPROFILE: home, TMPDIR: root,
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  };
  const options = { cwd, env, timeout: 20000, encoding: 'utf8' };
  const html = readFileSync(join(cwd, 'webview/dist/index.html'), 'utf8');
  for (const [, asset] of html.matchAll(/(?:src|href)="\.\/(assets\/[^"]+)"/g)) {
    if (!entries.includes('extension/webview/dist/' + asset)) throw new Error('Missing asset ' + asset);
  }
  execFileSync(process.execPath, ['--check', 'dist/extension.js'], options);
  execFileSync(process.execPath, ['-e', `
    const init = require('./ai-bridge/node_modules/sql.js');
    init().then(SQL => {
      const db = new SQL.Database();
      if (db.exec('SELECT 1')[0].values[0][0] !== 1) throw new Error('WASM probe failed');
      db.close();
    });
  `], options);
  const output = execFileSync(process.execPath, ['ai-bridge/daemon.js'], {
    ...options, input: '{"id":"smoke","method":"heartbeat"}\n',
  });
  const messages = output.trim().split(/\r?\n/).filter(line => line.startsWith('{')).map(line => JSON.parse(line));
  if (!messages.some(msg => msg.type === 'daemon' && msg.event === 'ready')
    || !messages.some(msg => msg.type === 'heartbeat' && msg.id === 'smoke')) {
    throw new Error('Packaged bridge failed the heartbeat probe');
  }
}

const root = realpathSync(mkdtempSync(join(tmpdir(), 'ccgui-vsix-')));
try {
  execFileSync('unzip', ['-q', archive, '-d', root]);
  smokeTest(root);
  console.log('Verified', entries.length, 'entries, sql.js WASM and bridge heartbeat');
  console.log(createHash('sha256').update(readFileSync(archive)).digest('hex'), archive);
} finally {
  rmSync(root, { recursive: true, force: true });
}
