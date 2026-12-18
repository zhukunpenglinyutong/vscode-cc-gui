import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync,
  renameSync, rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { getCommonNodeCandidates } from '../../nodeDetectorUtils';
import { isRecord } from './codemossJsonStore';
import { sdkPackage } from './ManagedSdkVersions';
import { isSdkVersion, sdkDownloadTimeoutMs, type SdkCatalog } from '../managedSdkProtocol';

const sdkName = 'claude-sdk';
export class SdkError extends Error {}

function check(condition: unknown, code = 'unsafe'): asserts condition {
  if (!condition) throw new SdkError(code);
}

const stat = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false });

function directory(path: string, create = false) {
  if (!stat(path) && create) mkdirSync(path, { mode: 0o700 });
  const info = stat(path);
  if (!info) return '';
  check(info.isDirectory());
  return [info.dev, info.ino].join('/');
}

function parents(create = false) {
  const home = homedir();
  check(isAbsolute(home) && directory(home));
  const root = realpathSync(home);
  const config = join(root, '.codemoss');
  const base = join(config, 'dependencies');
  const identity = [root, directory(root), directory(config, create), directory(base, create)].join(':');
  return { base, identity, target: join(base, sdkName) };
}

function metadata(file: string) {
  const info = stat(file);
  check(info?.isFile() && info.size > 0 && info.size <= 2 * 1024 * 1024 && info.nlink === 1n);
  const data: unknown = JSON.parse(readFileSync(file, 'utf8'));
  check(isRecord(data));
  return data;
}

// Compare the complete tree by identity, not just the version field. No code
// from an installed or newly downloaded package is ever imported by the host.
function fingerprint(root: string, allowBinLinks: boolean) {
  const digest = createHash('sha256');
  const files = new Set<string>();
  const binTargets = new Set<string>();
  let count = 0;
  function visit(path: string, depth: number) {
    check(depth <= 32);
    for (const name of readdirSync(path).sort()) {
      const child = join(path, name);
      const info = stat(child);
      check(++count <= 25_000 && info);
      digest.update(JSON.stringify([depth, name, String(info.dev), String(info.ino), String(info.ctimeNs), String(info.size)]));
      if (info.isDirectory()) {
        visit(child, depth + 1);
      } else if (info.isFile() && info.nlink === 1n) {
        files.add(child);
      } else {
        // Older npm installs link .bin commands to a sibling package. Never
        // follow links: match their targets against the ordinary files visited.
        check(allowBinLinks && info.isSymbolicLink() && info.nlink === 1n
          && basename(path) === '.bin' && basename(dirname(path)) === 'node_modules');
        const link = readlinkSync(child);
        check(/^\.\.\/(?:@[\w.-]+\/)?[\w-][\w.-]*(?:\/[\w-][\w.-]*)+$/.test(link));
        binTargets.add(join(path, link));
        digest.update(JSON.stringify(link));
      }
    }
  }
  visit(root, 0);
  for (const target of binTargets) check(files.has(target));
  return digest.digest('hex');
}

// npm can exit successfully after dropping a failed optional download. Older
// SDKs ship their own CLI and do not declare platform packages.
function checkStagedRuntime(target: string, optional: unknown) {
  if (optional === undefined) return;
  check(isRecord(optional), 'runtime');
  if (!Object.keys(optional).some(name => name.startsWith(sdkPackage + '-'))) return;
  const platform = sdkPackage + '-' + process.platform + '-' + process.arch;
  const candidates = process.platform === 'linux' ? [platform, platform + '-musl'] : [platform];
  for (const name of candidates) {
    const expected = optional[name];
    if (!isSdkVersion(expected)) continue;
    const dir = join(target, 'node_modules', name);
    const binary = stat(join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude'));
    if (!binary?.isFile() || !binary.size || (process.platform !== 'win32' && !(binary.mode & 0o111n))) continue;
    const pkg = metadata(join(dir, 'package.json'));
    if (pkg.name === name && pkg.version === expected) return;
  }
  throw new SdkError('runtime');
}

function inspect(target: string, kind: 'installed' | 'staged') {
  const id = directory(target);
  if (!id) return { version: null, stamp: '' };
  const stamp = id + ':' + fingerprint(target, kind === 'installed');
  for (const name of ['package.json', 'package-lock.json']) {
    if (stat(join(target, name))) metadata(join(target, name));
  }
  const dir = join(target, 'node_modules', sdkPackage);
  const pkg = metadata(join(dir, 'package.json'));
  check(pkg.name === sdkPackage && isSdkVersion(pkg.version));
  const root = isRecord(pkg.exports) ? pkg.exports['.'] ?? pkg.exports : pkg.exports;
  const esm = isRecord(root) ? root.import ?? root.default : root;
  const entry = esm ?? pkg.module ?? pkg.main ?? 'sdk.mjs';
  check(entry === './sdk.mjs' || entry === 'sdk.mjs');
  const sdk = stat(join(dir, 'sdk.mjs'));
  check(sdk?.isFile() && sdk.size > 0);
  if (kind === 'staged') checkStagedRuntime(target, pkg.optionalDependencies);
  return { version: pkg.version, stamp };
}

export function sdkProfile() {
  try {
    const storage = parents();
    return { ...storage, ...inspect(storage.target, 'installed') };
  } catch {
    throw new SdkError('unsafe');
  }
}
type Profile = ReturnType<typeof sdkProfile>;

function verify(before: Profile, authorize: () => void) {
  authorize();
  const current = sdkProfile();
  check(current.identity === before.identity && current.stamp === before.stamp, 'changed');
}

function inside(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
}

export function sdkNpm() {
  // Only standard Node installations. Never trust a workspace setting, PATH
  // lookup, npm.cmd, shell alias, or a webview-supplied command.
  for (const candidate of getCommonNodeCandidates(process.platform, {})) {
    if (!stat(candidate)) continue;
    const node = realpathSync(candidate);
    const windows = process.platform === 'win32';
    const root = windows ? dirname(candidate) : candidate.startsWith('/opt/homebrew/')
      ? '/opt/homebrew' : dirname(dirname(candidate));
    if (!inside(root, node) || basename(node) !== basename(candidate) || !stat(node)?.isFile()) continue;
    const bin = dirname(node);
    const locations = windows ? [join(bin, 'node_modules')] : [
      join(bin, '../lib/node_modules'), join(bin, '../libexec/lib/node_modules'),
      join(root, 'lib/node_modules'), join(root, 'share/nodejs'),
    ];
    for (const modules of locations) {
      const script = join(modules, 'npm/bin/npm-cli.js');
      if (!stat(script)) continue;
      const npm = realpathSync(script);
      if (inside(root, npm) && basename(npm) === 'npm-cli.js' && stat(npm)?.isFile()) return { node, npm };
    }
  }
  throw new SdkError('tool');
}

function download(tool: ReturnType<typeof sdkNpm>, stage: string, sandbox: string, version: string, signal: AbortSignal) {
  const env: NodeJS.ProcessEnv = {
    HOME: sandbox, USERPROFILE: sandbox, TMPDIR: sandbox, TEMP: sandbox, TMP: sandbox,
    PATH: dirname(tool.node), NPM_CONFIG_CACHE: join(sandbox, 'cache'),
    NPM_CONFIG_USERCONFIG: join(sandbox, 'user.npmrc'), NPM_CONFIG_GLOBALCONFIG: join(sandbox, 'global.npmrc'),
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
  };
  if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
  const args = [tool.npm, 'install', sdkPackage + '@' + version, '--save-exact', '--ignore-scripts',
    '--no-bin-links', '--no-audit', '--no-fund', '--workspaces=false', '--registry=https://registry.npmjs.org/',
    '--fetch-retries=1', '--prefix', stage];
  return new Promise<void>((resolve, reject) => {
    const proc = spawn(tool.node, args, { cwd: stage, env, stdio: 'ignore', shell: false, windowsHide: true });
    let timedOut = false;
    const stop = () => { proc.kill('SIGKILL'); };
    const timeout = setTimeout(() => { timedOut = true; stop(); }, sdkDownloadTimeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    function finish(code: number | null) {
      clearTimeout(timeout);
      signal.removeEventListener('abort', stop);
      if (code === 0 && !timedOut && !signal.aborted) resolve();
      else reject(new SdkError(timedOut ? 'timeout' : signal.aborted ? 'cancelled' : 'npm'));
    }
    proc.once('error', () => finish(null));
    proc.once('close', finish);
  });
}

interface Stage { path: string; stamp: string }

function activate(before: Profile, stage: Stage | undefined, authorize: () => void) {
  const { base, target } = before;
  const backup = before.version ? sdkName + '.backup-' + randomUUID() : undefined;
  const saved = backup ? join(base, backup) : undefined;
  const lock = join(base, '.ccgui-sdk-lock');
  check(!stat(lock), 'busy');
  mkdirSync(lock, { mode: 0o700 });
  const owner = directory(lock);
  let moved = false;
  try {
    if (stage) check(inspect(stage.path, 'staged').stamp === stage.stamp, 'changed');
    verify(before, authorize);
    if (saved) {
      check(!stat(saved), 'changed');
      renameSync(target, saved);
      moved = true;
      check(inspect(saved, 'installed').stamp === before.stamp, 'changed');
    }
    authorize();
    check(parents().identity === before.identity && !stat(target), 'changed');
    if (stage) renameSync(stage.path, target);
    return backup;
  } catch (error) {
    if (saved && moved) {
      // Never replace an entry created by another process during the swap.
      try {
        check(parents().identity === before.identity && !stat(target) && inspect(saved, 'installed').stamp === before.stamp);
        renameSync(saved, target);
      } catch {
        throw new SdkError('retained');
      }
    }
    throw error;
  } finally {
    try { if (parents().identity === before.identity && directory(lock) === owner) rmdirSync(lock); }
    catch { /* A changed lock is not ours to remove. */ }
  }
}

export interface SdkPreview {
  profile: Profile;
  catalog: SdkCatalog;
  revision: string;
}

export function checkSdkTarget({ profile, catalog }: SdkPreview, version: string | null) {
  check(version !== profile.version && (version === null || catalog.versions.includes(version)), 'invalid');
}

export async function changeSdk(preview: SdkPreview, version: string | null, authorize: () => void,
  signal: AbortSignal, tool: typeof sdkNpm) {
  const before = preview.profile;
  verify(before, authorize);
  checkSdkTarget(preview, version);
  if (version === null) return activate(before, undefined, authorize);

  const runtime = tool();
  verify(before, authorize);
  const profile = { ...before, ...parents(true) };
  verify(profile, authorize);
  const temp = mkdtempSync(join(profile.base, '.ccgui-sdk-'));
  const owner = directory(temp);
  check(owner);
  const path = join(temp, 'install');
  const sandbox = join(temp, 'sandbox');
  try {
    for (const dir of [path, sandbox]) mkdirSync(dir, { mode: 0o700 });
    writeFileSync(join(path, 'package.json'), '{"private":true}', { flag: 'wx', mode: 0o600 });
    authorize();
    await download(runtime, path, sandbox, version, signal);
    authorize();
    check(parents().identity === profile.identity && directory(temp) === owner, 'changed');
    const ready = inspect(path, 'staged');
    check(ready.version === version, 'npm');
    return activate(profile, { path, stamp: ready.stamp }, authorize);
  } finally {
    try {
      if (parents().identity === profile.identity && directory(temp) === owner) rmSync(temp, { recursive: true });
    } catch { /* Leave an unrecognised staging directory untouched. */ }
  }
}
