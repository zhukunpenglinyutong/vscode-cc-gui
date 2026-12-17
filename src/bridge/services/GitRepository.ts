import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync } from 'fs';
import { homedir } from 'os';
import { basename, dirname, isAbsolute, join, resolve } from 'path';
import { inWorkspace } from './ClaudeRuntime';

const ports = new Map([['https:', '443'], ['ssh:', '22'], ['git:', '9418'], ['http:', '80']]);

/** Identity for local comparison only. Never forward a config value or URL to the page. */
export function remoteIdentity(value: string) {
  if (!value || /[\s\x00-\x1f\\]/.test(value) || /^[a-z]:\//i.test(value)) return;
  const scp = !value.includes('://') && /^(?:[^@/:]+@)?([^@/:]+):(.+)$/.exec(value);
  const url = scp ? 'ssh://' + scp[1] + '/' + scp[2] : value;
  // Inspect the raw path before URL parsing can silently normalize away "..".
  const match = /^[a-z]+:\/\/[^/]+\/([^?#]*)/i.exec(url);
  if (!match || /%2f|%5c/i.test(match[1])) return;
  try {
    const { protocol, hostname, port } = new URL(url);
    if (!ports.has(protocol) || !hostname) return;
    let path = decodeURIComponent(match[1]).replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
    if (/[\x00-\x1f\\]/.test(path) || path.split('/').some(p => !p.trim() || p === '.' || p === '..')) return;
    const server = hostname.toLowerCase();
    if (server === 'github.com') path = path.toLowerCase();
    return server + (port && port !== ports.get(protocol) ? ':' + port : '') + '/' + path;
  } catch {
    return;
  }
}

function fromConfig(config: string) {
  let remote: string | undefined;
  let first: string | undefined;
  for (const raw of config.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('[')) {
      remote = /^\[remote\s+"([^"]+)"\]\s*(?:[#;].*)?$/i.exec(line)?.[1];
      continue;
    }
    if (!remote) continue;
    const match = /^url\s*=\s*(?:"([^"]+)"|([^"\s]+))\s*(?:[#;].*)?$/i.exec(line);
    if (!match) continue;
    const identity = remoteIdentity(match[1] ?? match[2]);
    if (remote === 'origin') return identity;
    first ??= identity;
  }
  return first;
}

function localFile(file: string) {
  if (realpathSync(file) !== file || !lstatSync(file).isFile()) throw new Error('Invalid Git metadata');
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('Invalid Git metadata');
    return readFileSync(fd, 'utf8').trim();
  } finally {
    closeSync(fd);
  }
}

function localPath(value: string) {
  return !/^(?:[\\/]{2}|[a-z][a-z0-9+.-]+:\/\/)/i.test(value) && !/[\x00\r\n]/.test(value);
}

function worktreeConfig(root: string, marker: string) {
  const pointer = /^gitdir:\s*(.+)$/.exec(localFile(marker))?.[1];
  if (!pointer || !localPath(pointer)) return;
  const dir = resolve(root, pointer);
  if (basename(dirname(dir)) !== 'worktrees' || realpathSync(dir) !== dir) return;
  const common = localFile(join(dir, 'commondir'));
  const backlink = localFile(join(dir, 'gitdir'));
  if (!localPath(common) || !localPath(backlink) || resolve(dir, backlink) !== marker) return;
  const git = resolve(dir, common);
  if (git !== dirname(dirname(dir))) return;
  return join(git, 'config');
}

// Read the nearest checkout's own remote, including linked worktrees. Never
// spawn Git, expand includes or inherit an unrelated home dotfiles repository.
function identity(directory: string, home: string) {
  for (let current = directory; current !== home || current === directory; current = dirname(current)) {
    const marker = join(current, '.git');
    const stat = lstatSync(marker, { throwIfNoEntry: false });
    if (stat) {
      const file = stat.isDirectory() ? join(marker, 'config') : worktreeConfig(current, marker);
      return file && fromConfig(localFile(file));
    }
    if (dirname(current) === current) break;
  }
}

function directory(value: unknown) {
  if (typeof value !== 'string' || !isAbsolute(value) || !localPath(value)) return;
  const cwd = realpathSync(value);
  if (localPath(cwd) && statSync(cwd).isDirectory()) return cwd;
}

/** Cache only within a single list operation. Reads must check both remotes again. */
export function repositoryMatcher(workspace: string) {
  try {
    const root = directory(workspace);
    const home = realpathSync(homedir());
    const remote = root && identity(root, home);
    if (!root || !remote) return;
    const cache = new Map<string, string | undefined>();
    const match = (value: unknown): string | undefined => {
      if (typeof value !== 'string') return;
      if (cache.has(value)) return cache.get(value);
      let result: string | undefined;
      try {
        const candidate = directory(value);
        if (candidate && !inWorkspace(root, candidate) && identity(candidate, home) === remote) result = candidate;
      } catch {
        // A removed checkout or broken metadata cannot extend discovery.
      }
      cache.set(value, result);
      return result;
    };
    return Object.assign(match, { remote });
  } catch {
    // Matching is optional. Current-directory history remains available.
    return;
  }
}
