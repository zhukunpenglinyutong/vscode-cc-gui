import * as fs from 'fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'path';
import { commitConfig, readSnapshot, type ConfigChange, type ConfigSnapshot } from '../configTransaction';
import { check, digest, HookError, parseObject, type Source } from './declarations';

const maxBytes = 128 * 1024;
export function checkSize(text: string) {
  check(Buffer.byteLength(text, 'utf8') <= maxBytes, 'SOURCE_TOO_LARGE');
  check(!/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(text), 'INVALID_REQUEST');
}

export function revision(snapshot: ConfigSnapshot) {
  return digest(JSON.stringify([snapshot.path, snapshot.version, snapshot.content]));
}

function physical(dir: string): string {
  check(isAbsolute(dir), 'INVALID_HOOK_PATH');
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat) {
    check(dirname(dir) !== dir, 'INVALID_HOOK_PATH');
    return join(physical(dirname(dir)), basename(dir));
  }
  check(fs.statSync(dir).isDirectory(), 'INVALID_HOOK_PATH');
  return fs.realpathSync(dir);
}

function inside(root: string, path: string) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

function snapshot(file: string, limit = maxBytes) {
  check(physical(dirname(file)) === dirname(file), 'INVALID_HOOK_PATH');
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  check(!stat || (stat.isFile() && stat.nlink === 1), 'LINKED_SOURCE_READ_ONLY');
  check(!stat || stat.size <= limit, 'SOURCE_TOO_LARGE');
  return readSnapshot(file);
}

export function sources(project: string, claude: string, codex: string): Source[] {
  const result: Source[] = [];
  function add(provider: Source['provider'], scope: Source['scope'], root: string) {
    if (provider === 'claude') {
      result.push({ provider, scope, location: join(root, scope === 'PROJECT_LOCAL' ? 'settings.local.json' : 'settings.json'),
        format: 'settings-json' });
      return;
    }
    result.push({ provider, scope, location: join(root, 'config.toml'), format: 'config-toml' });
    result.push({ provider, scope, location: join(root, 'hooks.json'), format: 'hooks-json' });
  }
  add('claude', 'GLOBAL', physical(claude));
  add('claude', 'PROJECT', join(project, '.claude'));
  add('claude', 'PROJECT_LOCAL', join(project, '.claude'));
  add('codex', 'GLOBAL', physical(codex));
  add('codex', 'PROJECT', join(project, '.codex'));
  return result;
}

export type Backup = { path: string; location: string; hash: string; after: string };

export class HookFiles {
  private readonly privateDir: string;
  constructor(readonly list: Source[], storage: string, private readonly workspaces: string[],
    private readonly dirty: (file: string) => boolean) {
    this.privateDir = join(physical(storage), 'hooks-v1');
  }

  target(location: unknown) {
    const found = this.list.filter(s => s.location === location);
    check(found.length === 1, 'INVALID_HOOK_PATH');
    const source = found[0];
    if (source.scope === 'GLOBAL') {
      check(!this.workspaces.some(root => inside(root, source.location)), 'INVALID_HOOK_PATH');
    }
    return source;
  }

  read(source: Source) {
    this.target(source.location);
    return snapshot(source.location);
  }

  writable(file: ConfigSnapshot) {
    return (file.mode & 0o200) !== 0 && !this.dirty(file.path);
  }

  directory(location: string) {
    const dir = join(this.privateDir, digest(location));
    check(!this.workspaces.some(root => inside(root, dir)) && physical(dir) === dir, 'INVALID_BACKUP_PATH');
    return dir;
  }

  state(location: string) {
    return snapshot(join(this.directory(location), 'disabled.json'), 1024 * 1024);
  }

  restore(source: Source, receipt: Backup | undefined, selected: unknown, current: string) {
    check(receipt && selected === receipt.path && source.location === receipt.location
      && dirname(receipt.path) === this.directory(source.location), 'INVALID_BACKUP_PATH');
    check(receipt.after === current, 'HOOK_REVISION_CONFLICT');
    const backup = snapshot(receipt.path, maxBytes * 7);
    check(backup.content && digest(backup.content) === receipt.hash, 'INVALID_BACKUP_PATH');
    const { value } = parseObject(backup.content);
    check(value.source === source.location && typeof value.editor === 'string', 'INVALID_BACKUP_PATH');
    return value.editor;
  }

  // Rotate only our own marked records. An unexpected file is a conflict,
  // never a candidate for cleanup or overwrite.
  private backup(location: string, editor: string) {
    const dir = this.directory(location);
    const slots = Array.from({ length: 20 }, (_, i) => join(dir, 'edit-' + i + '.json'));
    const file = slots.find(path => !fs.existsSync(path))
      ?? slots.sort((a, b) => fs.lstatSync(a).mtimeMs - fs.lstatSync(b).mtimeMs)[0];
    const before = snapshot(file, maxBytes * 7);
    if (before.content !== undefined) {
      const { value } = parseObject(before.content);
      check(value.source === location && value.schemaVersion === 1 && typeof value.editor === 'string', 'INVALID_BACKUP_PATH');
    }
    const content = JSON.stringify({ schemaVersion: 1, source: location, editor });
    return { before, content };
  }

  commit(target: ConfigSnapshot, content: string, editor: string | undefined, guards: ConfigChange[]) {
    checkSize(content);
    check(this.writable(target) && guards.every(change => !this.dirty(change.before.path)), 'HOOK_FILE_LOCKED');
    const backup = editor !== undefined && content !== target.content ? this.backup(target.path, editor) : undefined;
    try {
      commitConfig([...(backup ? [backup] : []), ...guards, { before: target, content }]);
    } catch {
      throw new HookError('WRITE_FAILED');
    }
    if (backup) return { path: backup.before.path, hash: digest(backup.content), location: target.path };
  }
}
