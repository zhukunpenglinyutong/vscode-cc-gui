import test from 'node:test';
import assert from 'node:assert/strict';
import { win32 as path } from 'node:path';
import { loadHost } from './test/load-host.mjs';

const local = 'D:\\Profiles\\Example\\AppData\\Local';
const nvm = path.join(local, 'Author Software\\nvm\\installs\\v24.17.0');
const standard = 'C:\\Program Files\\nodejs';
const project = 'D:\\Projects\\example';
const node = dir => path.join(dir, 'node.exe');
const npm = dir => path.join(dir, 'node_modules/npm/bin/npm-cli.js');

// Real path resolution and file identities are the OS boundary. No binaries are executed.
function windows(dir, target = dir, script = npm(target)) {
  const files = new Map([[node(dir), node(target)], [node(target), node(target)], [npm(target), script], [script, script]]);
  const {sdkNpm} = loadHost('src/bridge/services/ManagedSdk.ts', {}, {
    'node:fs': {
      lstatSync(file) {
        if (files.has(file)) return { isFile:()=>true, size:32n, mode:0o755n, dev:2n, ino:1n, ctimeNs:3n };
      },
      realpathSync(file) {
        if (file === project) return file;
        if (file === dir) return target;
        if (files.has(file)) return files.get(file);
        throw new Error('missing');
      },
    },
  });
  return (options={}) => sdkNpm({platform:'win32',env:{LOCALAPPDATA:local, PATH:dir},workspaces:[project],...options});
}

test('the managed SDK finds the paired npm for nvm, a trusted junction and user-local Node', () => {
  for (const [dir, target] of [[nvm,nvm], [standard,nvm], [standard,standard],
    [path.join(local, 'Programs/nodejs'),path.join(local, 'Programs/nodejs')]]) {
    const result = windows(dir, target)();
    assert.equal(result.node, node(target));
    assert.equal(result.npm, npm(target));
  }
  const custom = 'E:\\Apps\\Node 24';
  assert.equal(windows(custom)({configured:node(custom)}).npm, npm(custom));
});

test('manager environment selects only a real installation with a recognized version layout', () => {
  const home = 'E:\\Custom Manager';
  const alias = 'E:\\Current Node';
  const target = path.join(home, 'v24.17.0');
  const env = {NVM_HOME:home, NVM_SYMLINK:alias};
  assert.equal(windows(alias, target)({env}).node, node(target));
  assert.throws(() => windows(alias, path.join(home, 'other'))({env}), /tool/);
  const fnm = path.join(home, 'node-versions/v24.17.0/installation');
  assert.equal(windows(alias, fnm)({env:{FNM_DIR:home, FNM_MULTISHELL_PATH:alias}}).npm, npm(fnm));
  const volta = path.join(home, 'tools/image/node/24.17.0');
  assert.equal(windows(volta)({env:{VOLTA_HOME:home, PATH:volta}}).node, node(volta));
});

test('an arbitrary PATH entry, workspace install and escaped npm must never authorize execution', () => {
  const other = 'D:\\Other';
  for (const detect of [
    windows(other), windows(standard, other), windows(nvm, nvm, npm(other)),
    windows(nvm, nvm, path.join(nvm, 'other/npm-cli.js')),
    windows(path.join(nvm, 'project')),
    () => windows(project)({configured: node(project)}),
    () => windows(nvm)({workspaces:[local]}),
  ]) assert.throws(() => detect(), /tool/);
});

test('a configured Homebrew alias resolves inside the standard prefix only', () => {
  const configured = '/opt/homebrew/opt/node/bin/node';
  const install = '/opt/homebrew/Cellar/node/24.17.0';
  const npm = install + '/lib/node_modules/npm/bin/npm-cli.js';
  const file = { isFile: () => true, size:32n, mode:0o755n, dev:2n, ino:1n, ctimeNs:3n };
  const { sdkNpm } = loadHost('src/bridge/services/ManagedSdkTools.ts', {}, {
    'node:fs': {
      realpathSync(path) {
        if (path === configured) return install + '/bin/node';
        if (path === npm) return path;
        if (path === '/opt/homebrew/other/bin/node') return install + '/bin/node';
        throw new Error('missing');
      },
      lstatSync(path) { return path === npm || path === install + '/bin/node' ? file : undefined; },
    },
  });
  const options = { platform:'darwin', env:{}, configured };
  assert.equal(sdkNpm(options).npm, npm);
  assert.throws(() => sdkNpm({ ...options, configured:'/opt/homebrew/other/bin/node' }), /tool/);
  assert.throws(() => sdkNpm({ ...options, workspaces:[install] }), /tool/);
});
