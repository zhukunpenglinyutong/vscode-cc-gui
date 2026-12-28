import { lstatSync, realpathSync } from 'node:fs';
import { posix, win32 } from 'node:path';
import { getCommonNodeCandidates, isLikelyNodeExecutable } from '../../nodeDetectorUtils';

interface Discovery {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  configured?: string;
  workspaces?: string[];
}

export class SdkError extends Error {}

function localPath(file: string, windows: boolean) {
  if (!file || file.length > 4096 || /[\x00-\x1f]/.test(file)) return false;
  return windows ? /^[a-z]:[\\/][^:]+$/i.test(file) : posix.isAbsolute(file);
}

function inside(root: string, file: string, paths: typeof win32) {
  const name = paths.relative(root, file);
  return !paths.isAbsolute(name) && name !== '..' && !name.startsWith('..' + paths.sep);
}

// PATH locates the selected version but never grants permission to run software
// from an arbitrary directory. Check the physical target of version-manager junctions.
function managedWindowsVersion(root: string, env: NodeJS.ProcessEnv) {
  const roots = [env.NVM_HOME, env.APPDATA && win32.join(env.APPDATA, 'nvm'),
    env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'nvm'),
    env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, 'Author Software/nvm')];
  const match = (dir: string | undefined, pattern: RegExp) =>
    !!dir && localPath(dir, true) && pattern.test(win32.relative(dir, root));
  return roots.some(dir => match(dir, /^(?:installs\\)?v?\d+\.\d+\.\d+$/i))
    || match(env.FNM_DIR, /^node-versions\\v\d+\.\d+\.\d+\\installation$/i)
    || match(env.VOLTA_HOME, /^tools\\image\\node\\\d+\.\d+\.\d+$/i);
}

function identity(file: string, executable: boolean) {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
  if (!stat?.isFile() || !stat.size || (executable && !(stat.mode & 0o111n))) return;
  return [stat.dev, stat.ino, stat.size, stat.ctimeNs].join(':');
}

function candidates(standard: string[], windows: boolean, env: NodeJS.ProcessEnv, configured: string) {
  if (configured) return [configured];
  const search = new Set(standard);
  if (windows) {
    const aliases = [env.NVM_SYMLINK, env.FNM_MULTISHELL_PATH];
    for (const entry of [...aliases, ...(env.PATH ?? '').split(';')]) {
      if (entry && localPath(entry, true) && (aliases.includes(entry) || managedWindowsVersion(entry, env))) {
        search.add(win32.join(entry, 'node.exe'));
      }
    }
  }
  return search;
}

export function sdkNpm({ platform = process.platform, env = process.env, configured = '', workspaces = [] }: Discovery = {}) {
  const windows = platform === 'win32';
  const paths = windows ? win32 : posix;
  const { basename, dirname, join } = paths;
  const standard = getCommonNodeCandidates(platform, env);
  const excluded = (file: string) => workspaces.some(root => inside(root, file, paths));
  for (const candidate of candidates(standard, windows, env, configured)) {
    if (!localPath(candidate, windows) || !isLikelyNodeExecutable(candidate, platform) || excluded(candidate)) continue;
    try {
      const node = realpathSync(candidate);
      if (!localPath(node, windows) || excluded(node) || !isLikelyNodeExecutable(node, platform)) continue;
      const bin = dirname(node);
      const root = windows ? bin : candidate.startsWith('/opt/homebrew/') && standard.includes(candidate)
        ? '/opt/homebrew' : dirname(dirname(candidate));
      if (windows) {
        if (basename(node).toLowerCase() !== 'node.exe') continue;
        const trusted = [configured, ...standard].some(file => file && !paths.relative(file, node));
        if (!trusted && !managedWindowsVersion(bin, env)) continue;
      } else if (!inside(root, node, paths) || root === '/' || basename(dirname(candidate)) !== 'bin') continue;
      const nodeId = identity(node, !windows);
      if (!nodeId) continue;
      const locations = windows ? [join(bin, 'node_modules')] : [
        join(bin, '../lib/node_modules'), join(bin, '../libexec/lib/node_modules'),
        join(root, 'lib/node_modules'), join(root, 'share/nodejs'),
      ];
      for (const modules of new Set(locations)) {
        const script = join(modules, 'npm/bin/npm-cli.js');
        if (!lstatSync(script, { throwIfNoEntry: false })) continue;
        const npm = realpathSync(script);
        if (!inside(root, npm, paths) || excluded(npm) || basename(npm) !== 'npm-cli.js') continue;
        if (windows && paths.relative(script, npm)) continue;
        const npmId = identity(npm, false);
        if (npmId) return { node, npm, stamp: nodeId + '/' + npmId };
      }
    } catch {
      // Missing, unreadable or broken candidates confer no authority to run a tool.
    }
  }
  throw new SdkError('tool');
}
