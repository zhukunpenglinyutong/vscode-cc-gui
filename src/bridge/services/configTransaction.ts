import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

/** Only messages from this type are safe to send over the bridge. */
export class ConfigError extends Error {}

export interface ConfigSnapshot {
  path: string;
  content: string | undefined;
  mode: number;
  version?: string;
  identity?: string;
}
export interface ConfigChange {
  before: ConfigSnapshot;
  content: string | undefined;
}

// Rename changes ctime. Track the staged inode and its data separately from the full version.
function identity(stat: fs.BigIntStats): string {
  return [stat.dev, stat.ino, stat.mtimeNs, stat.size, stat.mode].join('/');
}

function stamp(stat: fs.BigIntStats): string {
  return [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.mode].join('-');
}

function conflict(file: string): ConfigError {
  return new ConfigError(`Write conflict in ${path.basename(file)}. Refresh and check external changes.`);
}

export function readSnapshot(file: string): ConfigSnapshot {
  const name = path.basename(file);
  let stat: fs.BigIntStats;
  try {
    stat = fs.lstatSync(file, { bigint: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { path: file, content: undefined, mode: 0o600 };
    }
    throw new ConfigError(`Cannot access ${name}. Check permissions.`);
  }
  if (!stat.isFile() || stat.nlink !== 1n) throw new ConfigError(`Expected a regular, non-symlink ${name}.`);
  try {
    const bytes = fs.readFileSync(file);
    const content = bytes.toString('utf8');
    if (!Buffer.from(content, 'utf8').equals(bytes)) throw new ConfigError(`Invalid UTF-8 in ${name}.`);
    const version = stamp(stat);
    if (version !== stamp(fs.lstatSync(file, { bigint: true }))) throw conflict(file);
    return { path: file, content, mode: Number(stat.mode & 0o777n), version, identity: identity(stat) };
  } catch (error) {
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`Cannot read ${name}. Check permissions.`);
  }
}

function verify(expected: ConfigSnapshot): void {
  const current = readSnapshot(expected.path);
  if (expected.version !== current.version || expected.content !== current.content) throw conflict(expected.path);
}

function stage(file: string, content: string, temps: Set<string>) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = path.join(dir, `.${path.basename(file)}.${randomUUID()}.tmp`);
  const fd = fs.openSync(temp, 'wx', 0o600);
  temps.add(temp);
  try {
    fs.writeFileSync(fd, content, 'utf8');
    fs.fsyncSync(fd);
    return { temp, identity: identity(fs.fstatSync(fd, { bigint: true })) };
  } finally {
    fs.closeSync(fd);
  }
}

interface Replacement {
  before: ConfigSnapshot;
  identity: string;
  content: string;
  written?: ConfigSnapshot;
}

function compensate(replacements: Replacement[], temps: Set<string>): boolean {
  let restored = true;
  for (const item of replacements.reverse()) {
    const { before, written } = item;
    try {
      const temp = before.content === undefined ? undefined : stage(before.path, before.content, temps).temp;
      if (written) verify(written);
      else confirmReplacement(item);
      if (temp) {
        fs.chmodSync(temp, before.mode);
        fs.renameSync(temp, before.path);
        temps.delete(temp);
      } else {
        fs.unlinkSync(before.path);
      }
    } catch {
      // Never restore over an external edit. Still attempt the other files.
      restored = false;
    }
  }
  return restored;
}

function confirmReplacement(item: Replacement): ConfigSnapshot {
  const current = readSnapshot(item.before.path);
  if (current.identity !== item.identity || current.content !== item.content) throw conflict(item.before.path);
  return current;
}

/** Callers put the activation record last. Unchanged and absent files remain concurrency guards. */
export function commitConfig(changes: ConfigChange[]): void {
  const temps = new Set<string>();
  const replacements: Replacement[] = [];
  const expected = changes.map(change => change.before);
  try {
    const prepared = changes.map(({ before, content }) => {
      if (before.content === content || content === undefined) return undefined;
      if (!(before.mode & 0o200)) throw new ConfigError(`${path.basename(before.path)} is read-only.`);
      return { before, content, ...stage(before.path, content, temps) };
    });
    for (const [index, change] of prepared.entries()) {
      if (!change) continue;
      const { before, temp } = change;
      expected.forEach(verify);
      fs.renameSync(temp, before.path);
      temps.delete(temp);
      // Register before any fallible read, including confirmation of the final activation file.
      const item: Replacement = change;
      replacements.push(item);
      item.written = confirmReplacement(item);
      expected[index] = item.written;
    }
    expected.forEach(verify);
  } catch (error) {
    if (!compensate(replacements, temps)) {
      throw new ConfigError('Write conflict. Could not safely restore all files. Check the configuration before retrying.');
    }
    if (error instanceof ConfigError) throw error;
    throw new ConfigError('Cannot write provider configuration. Check file permissions and disk space.');
  } finally {
    let cleanupFailed = false;
    for (const file of temps) {
      try { fs.unlinkSync(file); } catch { cleanupFailed = true; }
    }
    if (cleanupFailed) throw new ConfigError('Provider switch failed. Check for temporary configuration files.');
  }
}
