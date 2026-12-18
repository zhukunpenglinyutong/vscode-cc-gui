import * as fs from 'fs';
import * as path from 'path';

export type FileHistoryProvider = 'claude' | 'codex' | 'omp';
export interface ListedFile {
  file: string;
  root: string;
  version: string;
}

/** Reject aliases, including symlinks in any parent under a configured root. */
export function captureListedFile(root: string, file: string): ListedFile | undefined {
  try {
    if (!path.isAbsolute(root) || !file.endsWith('.jsonl')) return;
    const relative = path.relative(root, file);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return;
    if (fs.realpathSync(root) !== root || fs.realpathSync(file) !== file) return;
    const stat = fs.lstatSync(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n) return;
    const version = [stat.dev, stat.ino, stat.ctimeNs, stat.mtimeNs, stat.size].join('/');
    return { file, root, version };
  } catch {
    // Unreadable files may still be listed but cannot be deleted.
    return;
  }
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function matchesWorkspace(cwd: unknown, workspace: string): boolean {
  if (typeof cwd !== 'string' || !path.isAbsolute(cwd)) return false;
  const relative = path.relative(workspace, fs.realpathSync(cwd));
  return !relative.startsWith('..') && !path.isAbsolute(relative);
}

function* readRows(file: string): Iterable<unknown> {
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (line.trim()) yield JSON.parse(line);
  }
}

/** Verify all native metadata on the same snapshot used to load or delete a session. */
export function matchesHistoryIdentity(
  rows: Iterable<unknown>, provider: FileHistoryProvider, sessionId: string, workspace: string,
): boolean {
  let found = false;
  let verifiedCwd: unknown;
  for (const row of rows) {
    if (!record(row)) return false;
    if (provider === 'claude') {
      if (row.sessionId !== undefined && row.sessionId !== sessionId) return false;
      if (row.cwd !== undefined && row.cwd !== verifiedCwd) {
        if (!matchesWorkspace(row.cwd, workspace)) return false;
        verifiedCwd = row.cwd;
      }
      if (row.sessionId === sessionId && row.cwd) found = true;
    } else {
      const codex = provider === 'codex';
      if (row.type !== (codex ? 'session_meta' : 'session')) continue;
      const meta = codex ? row.payload : row;
      if (!record(meta) || (meta.session_id ?? meta.id) !== sessionId) return false;
      if (meta.id !== undefined && meta.id !== sessionId) return false;
      if (!matchesWorkspace(meta.cwd, workspace)) return false;
      found = true;
    }
  }
  return found;
}

export function verifyListedFile(
  target: ListedFile, provider: FileHistoryProvider, id: string, workspace: string,
): 'verified' | 'changed' | 'unverified' | 'failed' {
  const unchanged = () => captureListedFile(target.root, target.file)?.version === target.version;
  try {
    if (!unchanged()) return 'changed';
    if (provider === 'claude' && path.basename(target.file) !== id + '.jsonl') return 'unverified';
    if (!matchesHistoryIdentity(readRows(target.file), provider, id, workspace)) return 'unverified';
    if (!unchanged()) return 'changed';
    return 'verified';
  } catch {
    return 'failed';
  }
}

export function removeListedFile(
  target: ListedFile, provider: FileHistoryProvider, id: string, workspace: string,
): 'deleted' | 'changed' | 'unverified' | 'failed' | 'busy' {
  const status = verifyListedFile(target, provider, id, workspace);
  if (status !== 'verified') return status;
  try {
    if (fs.existsSync(target.file + '.lock') || fs.existsSync(target.file.slice(0, -6) + '.lock')) return 'busy';
    fs.unlinkSync(target.file);
    return 'deleted';
  } catch {
    return 'failed';
  }
}
