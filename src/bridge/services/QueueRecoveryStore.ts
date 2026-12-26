import { createHash, randomUUID } from 'crypto';
import * as fs from 'fs';
import { join } from 'path';
import { commitConfig, readSnapshot } from './configTransaction';
import { isRecord } from './fileUndoPlan';
import { attachment, queueId, queueIds, queueRows, requireQueue, type QueueRow } from './queueRows';

interface Backup {
  owner:string;
  revision:number;
  savedAt:number;
  pid:number;
  items:QueueRow[];
}

type Data = Record<string,unknown>;
const mb = 1024 * 1024;
const lifetime = 7 * 86400000;
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const active = new Set<string>();
const sweeps = new Map<string,number>();

function privateDir(path: string) {
  fs.mkdirSync(path, { recursive:true, mode:0o700 });
  requireQueue(fs.lstatSync(path).isDirectory(), 'QUEUE_UNSAFE_PATH');
  return path;
}

function cacheDir(storage: string) {
  return privateDir(join(privateDir(storage), 'queue-recovery'));
}

function key(cwd: string, provider: string, session: string) {
  return digest(JSON.stringify([fs.realpathSync(cwd), provider, session]));
}

function live(record: Backup) {
  if (record.pid === process.pid) return active.has(record.owner);
  try { process.kill(record.pid, 0); return true; }
  catch (e) { return !(e instanceof Error && 'code' in e && e.code === 'ESRCH'); }
}

function records(content?: string): Backup[] {
  if (content === undefined) return [];
  requireQueue(Buffer.byteLength(content) <= 8 * mb, 'QUEUE_MANIFEST_TOO_LARGE');
  const parsed: unknown = JSON.parse(content);
  requireQueue(Array.isArray(parsed));
  const owners = new Set<string>();
  return parsed.map((entry: unknown) => {
    requireQueue(isRecord(entry) && queueId(entry.owner) && !owners.has(entry.owner)
      && typeof entry.revision === 'number' && Number.isSafeInteger(entry.revision) && entry.revision > 0
      && typeof entry.savedAt === 'number' && Number.isSafeInteger(entry.savedAt)
      && typeof entry.pid === 'number' && Number.isSafeInteger(entry.pid) && entry.pid > 0);
    owners.add(entry.owner);
    return { owner:entry.owner, revision:entry.revision, savedAt:entry.savedAt, pid:entry.pid, items:queueRows(entry.items) };
  });
}

function referenced(backups: Backup[]) {
  return new Set(backups.flatMap(group => group.items.flatMap(row => row.attachments?.map(a => a.blobHash) ?? [])));
}

function prune(dir: string, backups: Backup[]) {
  const hashes = referenced(backups);
  for (const entry of fs.readdirSync(dir, { withFileTypes:true })) {
    if (entry.isFile() && /^[a-f0-9]{64}$/.test(entry.name) && !hashes.has(entry.name)) fs.unlinkSync(join(dir, entry.name));
  }
}

function size(dir: string) {
  let total = 0;
  for (const file of fs.readdirSync(dir, { withFileTypes:true })) {
    if (file.isFile()) total += fs.lstatSync(join(dir, file.name)).size;
  }
  return total;
}

function folders(root: string) {
  return fs.readdirSync(root, { withFileTypes:true })
    .filter(folder => folder.isDirectory() && /^[a-f0-9]{64}$/.test(folder.name)).map(folder => join(root, folder.name));
}

function save(dir: string, before: ReturnType<typeof readSnapshot>, backups: Backup[]) {
  const content = backups.length ? JSON.stringify(backups) : undefined;
  requireQueue(!content || Buffer.byteLength(content) <= 8 * mb, 'QUEUE_MANIFEST_TOO_LARGE');
  if (content !== undefined) commitConfig([{ before, content }]);
  else if (before.content !== undefined) {
    requireQueue(readSnapshot(before.path).version === before.version, 'STALE_REVISION');
    fs.unlinkSync(before.path);
  }
  // A committed ownership transfer must stay successful even if reclamation fails.
  try { prune(dir, backups); } catch { /* Retry on the next sweep. */ }
}

function sweep(root: string) {
  const now = Date.now();
  if (now - (sweeps.get(root) ?? 0) < 3600000) return;
  sweeps.set(root, now);
  for (const dir of folders(root)) {
    try {
      const before = readSnapshot(join(dir, 'queue.json'));
      const kept = records(before.content).filter(row => live(row) || (row.items.length && now - row.savedAt < lifetime));
      save(dir, before, kept);
      if (!kept.length && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
    } catch { /* Leave damaged or busy sessions untouched, isolated from all other queues. */ }
  }
}

function readBlob(dir: string, hash: string) {
  const path = join(dir, hash);
  const stat = fs.lstatSync(path);
  requireQueue(stat.isFile() && stat.nlink === 1 && stat.size <= 32 * mb, 'QUEUE_INVALID_ATTACHMENT');
  const bytes = fs.readFileSync(path);
  requireQueue(digest(bytes) === hash, 'QUEUE_INVALID_ATTACHMENT');
  return bytes;
}

function restoreFiles(dir: string, row: QueueRow) {
  if (!row.attachments?.length) return row;
  const attachments = row.attachments.map(({ blobHash, ...file }) =>
    ({ ...file, data:readBlob(dir, blobHash).toString('base64') }));
  return { ...row, attachments };
}

function preview(dir: string, row: QueueRow) {
  // Only a successful restore may return the attachment bytes.
  const { attachments, ...item } = row;
  const metadata = attachments?.map(({ id, fileName, mediaType }) => ({ id, fileName, mediaType, data:'' }));
  try {
    for (const file of attachments ?? []) readBlob(dir, file.blobHash);
    return { ...item, attachments:metadata };
  } catch { return { ...item, attachments:metadata, error:'QUEUE_INVALID_ATTACHMENT' }; }
}

export function clearQueueBackups(storage: string | undefined, cwd: string, provider: string, ids: string[]) {
  if (!storage || !fs.existsSync(join(storage, 'queue-recovery'))) return;
  const root = cacheDir(storage);
  for (const id of ids) {
    const dir = join(root, key(cwd, provider, id));
    if (!fs.existsSync(dir)) continue;
    privateDir(dir);
    const before = readSnapshot(join(dir, 'queue.json'));
    requireQueue(!records(before.content).some(live), 'QUEUE_BUSY');
    save(dir, before, []);
  }
}

// One manifest per native session makes restore and release of the source rows
// one atomic replacement. A provisional chat stays in VS Code page state.
export class QueueRecoveryStore {
  readonly owner = randomUUID();
  private revision = 0;
  private readonly staged = new Map<string,Buffer>();
  private readonly dir: string;
  private readonly root: string;
  private readonly path: string;
  private readonly offered = new Map<string,number>();

  constructor(storage: string, cwd: string, provider: string, readonly session: string) {
    this.root = cacheDir(storage);
    sweep(this.root);
    this.dir = privateDir(join(this.root, key(cwd, provider, session)));
    this.path = join(this.dir, 'queue.json');
    active.add(this.owner);
  }

  release() {
    this.staged.clear();
    active.delete(this.owner);
  }

  private put(value: unknown) {
    attachment(value);
    requireQueue(isRecord(value) && typeof value.data === 'string' && value.data.length <= Math.ceil(32 * mb / 3) * 4);
    const bytes = Buffer.from(value.data, 'base64');
    requireQueue(bytes.length && bytes.length <= 32 * mb && bytes.toString('base64') === value.data);
    const blobHash = digest(bytes);
    const used = [...this.staged.values()].reduce((n, file) => n + file.length, 0);
    requireQueue(used + bytes.length <= 256 * mb, 'QUEUE_QUOTA_EXCEEDED');
    this.staged.set(blobHash, bytes);
    return { blobHash };
  }

  private persistFiles(items: QueueRow[], current?: Backup) {
    const previous = referenced(current ? [current] : []);
    const files = new Map<string,Buffer>();
    for (const row of items) for (const { blobHash } of row.attachments ?? []) {
      const bytes = this.staged.get(blobHash);
      requireQueue(bytes || previous.has(blobHash), 'QUEUE_INVALID_ATTACHMENT');
      if (bytes && !fs.existsSync(join(this.dir, blobHash))) files.set(blobHash, bytes);
      else readBlob(this.dir, blobHash);
    }
    if (!files.size) return;
    const extra = [...files.values()].reduce((n, file) => n + file.length, 0);
    requireQueue(size(this.dir) + extra <= 256 * mb &&
      folders(this.root).reduce((sum, folder) => sum + size(folder), extra) <= 512 * mb, 'QUEUE_QUOTA_EXCEEDED');
    for (const [hash, bytes] of files) fs.writeFileSync(join(this.dir, hash), bytes, { flag:'wx', mode:0o600 });
  }

  private transfer(request: Data, backups: Backup[], items: QueueRow[]) {
    const { action, itemId } = request;
    const sources = queueIds(request.sourceOwners);
    const selected = new Set(action === 'restore' ? queueIds(request.requestedIds) : []);
    if (action === 'retryItem' || itemId !== undefined) requireQueue(queueId(itemId));
    const existing = new Set(items.map(row => row.id));
    let changed = false;
    for (const owner of sources) {
      const source = backups.find(group => group.owner === owner);
      requireQueue(source && !live(source) && this.offered.get(owner) === source.revision, 'STALE_REVISION');
      source.items = source.items.filter(row => {
        if (itemId !== undefined && row.id !== itemId) return true;
        if (action !== 'discard') {
          if (existing.has(row.id) || (action === 'restore' && (row.dispatching || !selected.has(row.id)))) return true;
          existing.add(row.id);
          const restored: QueueRow = { ...row, dispatching:false };
          delete restored.status;
          delete restored.steerReason;
          items.push(restored);
        }
        changed = true;
        return false;
      });
      if (source.items.length) source.revision++;
    }
    requireQueue(changed, 'STALE_REVISION');
  }

  // A new page may have kept only part of its local draft. Reconcile the
  // IDs it has recovered with the inactive copies offered to this page.
  private reconcile(backups: Backup[], items: QueueRow[], dispatchId?: string) {
    const ids = new Set(items.map(item => item.id));
    let changed = false;
    for (const source of backups) {
      if (this.offered.get(source.owner) !== source.revision || live(source)) continue;
      const pending = source.items.filter(item => !ids.has(item.id));
      const sent = pending.find(item => item.id === dispatchId);
      if (pending.length === source.items.length && (!sent || sent.dispatching)) continue;
      if (sent) sent.dispatching = true;
      source.items = pending;
      source.revision++;
      changed = true;
    }
    return changed;
  }

  run(request: Data) {
    requireQueue(fs.lstatSync(this.root).isDirectory() && fs.lstatSync(this.dir).isDirectory(), 'QUEUE_UNSAFE_PATH');
    const { action, revision, itemId } = request;
    if (action === 'putAttachment') return this.put(request.attachment);
    const before = readSnapshot(this.path);
    let backups = records(before.content);
    const current = backups.find(item => item.owner === this.owner);
    let items = current?.items ?? [];
    if (action !== 'bind' && action !== 'list') {
      requireQueue(typeof revision === 'number' && Number.isSafeInteger(revision) && revision > this.revision, 'STALE_REVISION');
      if (action === 'markDispatch') {
        requireQueue(queueId(itemId));
        items = items.map(item => item.id === itemId ? { ...item, dispatching:true } : item);
      } else {
        requireQueue(action === 'write' || action === 'restore' || action === 'retryItem' || action === 'discard');
        if (action !== 'discard') {
          items = queueRows(request.items);
          this.persistFiles(items, current);
        }
        if (action !== 'write') this.transfer(request, backups, items);
      }
      const refresh = action === 'markDispatch' && queueId(itemId)
        ? this.reconcile(backups, items, itemId)
        : action === 'write' && this.reconcile(backups, items);
      backups = backups.filter(group => group.owner !== this.owner && group.items.length);
      if (items.length) backups.push({ owner:this.owner, pid:process.pid, savedAt:Date.now(), revision, items });
      const restored = action === 'restore' || action === 'retryItem' ? items.map(row => restoreFiles(this.dir, row)) : undefined;
      save(this.dir, before, backups);
      this.revision = revision;
      this.staged.clear();
      if (!refresh && (action === 'write' || action === 'markDispatch')) return {};
      return { items:restored, candidates:this.candidates(backups) };
    }
    return { owner:this.owner, revision:this.revision, candidates:this.candidates(backups),
      items:action === 'list' ? items.map(row => restoreFiles(this.dir, row)) : undefined };
  }

  private candidates(backups: Backup[]) {
    this.offered.clear();
    return backups.filter(group => !live(group)).map(({ owner, revision, items }) => {
      this.offered.set(owner, revision);
      return { owner, revision, items:items.map(row => preview(this.dir, row)) };
    });
  }
}
