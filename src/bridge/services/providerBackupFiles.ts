import { createHash } from 'crypto';
import * as fs from 'fs';
import { basename, dirname, extname, isAbsolute, join } from 'path';
import { BackupError, backupLimit } from './providerBackupCodec.ts';
import { commitConfig, readSnapshot, type ConfigSnapshot } from './configTransaction.ts';

function canonical(path: string) {
  if (!isAbsolute(path)) throw new BackupError();
  return join(fs.realpathSync(dirname(path)), basename(path));
}

function checkSidecars(path: string) {
  for (const suffix of ['-wal', '-journal']) {
    const stat = fs.lstatSync(path + suffix, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.size > 0)) throw new BackupError('liveDatabase');
  }
}

export function readBackup(path: string, database: boolean) {
  const file = canonical(path);
  if (extname(file).toLowerCase() !== (database ? '.db' : '.json')) throw new BackupError();
  if (database) checkSidecars(file);
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n) throw new BackupError();
  if (stat.size > (database ? 64 * 1024 * 1024 : backupLimit)) throw new BackupError('tooLarge');
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
  try {
    const bytes = Buffer.alloc(Number(stat.size));
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!count) throw new BackupError('changed');
      offset += count;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    if (stat.dev !== after.dev || stat.ino !== after.ino || stat.ctimeNs !== after.ctimeNs) throw new BackupError('changed');
    if (database) checkSidecars(file);
    const digest = createHash('sha256').update(bytes).digest('hex');
    const version = [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/');
    return { file, bytes, digest, version };
  } finally { fs.closeSync(fd); }
}

export function verifyConfig(before: ConfigSnapshot) {
  const current = readSnapshot(before.path);
  if (current.version !== before.version || current.content !== before.content) throw new BackupError('changed');
}

export function saveBackup(path: string, content: string, source: ConfigSnapshot) {
  const file = canonical(path);
  if (extname(file).toLowerCase() !== '.json' || file.toLowerCase() === canonical(source.path).toLowerCase()) {
    throw new BackupError();
  }
  if (fs.lstatSync(file, { throwIfNoEntry: false })) throw new BackupError('exists');
  verifyConfig(source);
  // No backup may overwrite another IDE's newer copy. The source version
  // remains an unchanged transaction guard through replacement and readback.
  commitConfig([{ before: source, content: source.content },
    { before: { path: file, mode: 0o600, content: undefined }, content }]);
}
