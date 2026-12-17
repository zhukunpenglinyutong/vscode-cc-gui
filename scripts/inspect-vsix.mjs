// Inspect only the locally built package. Run from the extracted tree so that
// resolving a missing runtime module cannot use the checkout's node_modules.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { posix } from 'node:path';
import { createRequire } from 'node:module';
import { checkEntries } from './vsix.mjs';

const archive = resolve(process.argv[2]);
const entries = execFileSync('unzip', ['-Z1', archive], { encoding: 'utf8' }).trim().split(/\r?\n/);
checkEntries(entries);

async function inspectWebview(cwd) {
  const { init, parse } = createRequire(new URL('../webview/package.json', import.meta.url))('es-module-lexer');
  await init;
  const base = 'extension/webview/dist/';
  const files = new Set(entries.filter(file => file.startsWith(base)).map(file => file.slice(base.length)));
  const center = new Set(['basic_settings','provider_settings','advanced_settings','managed_sdk','ecosystem_settings']);
  let worker = false;
  let report = false;
  for (const file of files) {
    if (!/\.(?:js|css|html)$/.test(file)) continue;
    const text = readFileSync(join(cwd, 'webview/dist', file), 'utf8');
    if (/cc-gui-webview\.local|cc-gui-font\.local|github\.com\/zhukunpenglinyutong\/jetbrains-cc-gui/.test(text)) {
      throw new Error('Unexpected JetBrains origin in ' + file);
    }
    if (file === 'index.html' && !/<script type="module"[^>]+src="\.\/assets\/index\.js"/.test(text)) {
      throw new Error('Expected a local ESM entry');
    }
    if (file.endsWith('.js')) {
      for (const event of center) if (text.includes(event + '_result')) center.delete(event);
    }
    if (file.endsWith('.js') && text.includes('new Worker(') && text.includes('new Blob(') && text.includes('createObjectURL')) worker = true;
    if (file.endsWith('.js') && text.includes('usage_sync') && text.includes('new Worker(')) report = true;
    if (file.endsWith('.js') && text.includes('JetBrains Marketplace') && text.includes('usage_export')) {
      throw new Error('Unexpected marketplace on share sheet');
    }
    const references = file.endsWith('.js') ? parse(text)[0].map(item => item.n).filter(Boolean)
      : [...text.matchAll(/(?:url\(["']?|(?:href|src)=")([^"')?#]+)/g)].map(match => match[1]);
    for (const name of references) {
      if (name.startsWith('data:')) continue;
      const ref = posix.join(posix.dirname(file), name);
      if (!files.has(ref)) throw new Error('Unresolved resource ' + ref + ' from ' + file);
    }
  }
  if (center.size) throw new Error('Missing settings receivers: ' + [...center].join(', '));
  if (!report || !worker || ![...files].some(f => f.endsWith('.png')) || ![...files].some(f => f.endsWith('.ttf'))) {
    throw new Error('Missing inline worker, local image or font');
  }
}

async function smokeTest(root) {
  const home = join(root, 'home');
  mkdirSync(home);
  const cwd = join(root, 'extension');
  const env = {
    PATH: process.env.PATH, __AI_BRIDGE_ENV_PROBED: '1', HOME: home, USERPROFILE: home, TMPDIR: root,
    CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude'),
  };
  const options = { cwd, env, timeout: 20000, encoding: 'utf8' };
  await inspectWebview(cwd);
  execFileSync(process.execPath, ['--check', 'dist/extension.js'], options);
  execFileSync(process.execPath, ['-e', `
    const load = require('node:module').createRequire(process.cwd() + '/ai-bridge/package.json');
    if (load('smol-toml').parse('a=1').a !== 1 || load('yaml').parse('a: 1').a !== 1)
      throw new Error('Bridge parser probe failed');
    const init = load('sql.js');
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
  await smokeTest(root);
  for (const suite of ['runtime-c-integration.test.mjs', 'history-c.test.mjs', 'steer-history-c.test.mjs', 'test/packaged-panels.mjs',
    'codex-runtime-d.test.mjs', 'codex-interactions-d.test.mjs', 'codex-modes-integration-d.test.mjs',
    'codex-catalog-integration-d.test.mjs', 'codex-history-d.test.mjs',
    'history-pages-e.test.mjs', 'history-recovery-e.test.mjs', 'history-annotations-e.test.mjs',
    'repository-history-e.test.mjs', 'notifications-e.test.mjs', 'markdown-reviews-e.test.mjs',
    'history-profile-e.test.mjs', 'cli-runtime-acp-f.test.mjs', 'cli-runtime-once-f.test.mjs',
    'cli-runtime-history-f.test.mjs', 'cli-runtime-controls-f.test.mjs', 'cli-runtime-agy-f.test.mjs', 'cli-updates-f.test.mjs',
    'session-suppliers-g.test.mjs', 'settings-profile-g.test.mjs', 'settings-center-plus.test.mjs']) {
    execFileSync(process.execPath, [resolve('scripts', suite), join(root, 'extension')], {
      cwd: root, timeout: 90000, stdio: 'inherit',
      env: { CCGUI_PACKAGED: join(root, 'extension'), HOME: join(root, 'home'), USERPROFILE: join(root, 'home'),
        CODEX_HOME: join(root, 'home/.codex'), CLAUDE_CONFIG_DIR: join(root, 'home/.claude'),
        TMPDIR: root, PATH: process.env.PATH },
    });
  }
  console.log('Verified', entries.length, 'entries, sql.js WASM and bridge heartbeat');
  console.log(createHash('sha256').update(readFileSync(archive)).digest('hex'), archive);
} finally {
  rmSync(root, { recursive: true, force: true });
}
