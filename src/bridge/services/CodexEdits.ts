import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'util';
import type { BridgeMessage } from '../types';
import { postJson } from '../handlers/helpers';
import { UndoFileHandler } from '../handlers/UndoFileHandler';
import type { ChatBinding } from './ChatSessions';
import type { DiffService } from './DiffService';
import type { FileUndoService } from './FileUndoService';
import { isRecord } from './fileUndoPlan';

interface Patch {
  filePath: string;
  kind: string;
  diff: string;
  move?: string;
}

/** Use the same shape for item notifications and the CLI's hydrated approval.
 * Missing preview data can never authorize an approval or mint undo evidence. */
function patches(input: unknown): Patch[] {
  if (!isRecord(input)) return [];
  const source = input.proposedChanges ?? input.proposed_changes ?? input.changes ?? input.fileChanges ?? input.files;
  const rows: unknown[] = Array.isArray(source) ? source : isRecord(source)
    ? Object.entries(source).map(([path, value]) => isRecord(value) ? { path, ...value } : undefined) : [];
  const result: Patch[] = [];
  for (const row of rows) {
    if (!isRecord(row) || typeof row.path !== 'string' || !row.path.trim()) return [];
    const meta = isRecord(row.kind) ? row.kind : row;
    const kind = isRecord(row.kind) ? meta.type : row.kind ?? row.type;
    const diff = row.diff ?? row.unified_diff;
    const move = meta.movePath ?? meta.move_path ?? row.movePath ?? row.move_path ?? row.newPath;
    if (typeof kind !== 'string' || !['update', 'add', 'delete'].includes(kind)
      || (kind !== 'update' && row.content !== undefined && row.content !== diff)
      || typeof diff !== 'string' || !diff || (move != null && typeof move !== 'string')) return [];
    result.push({ filePath: row.path, kind, diff, move: move ?? undefined });
  }
  return result;
}

export function canReviewFileChange(params: unknown, current: unknown = params): boolean {
  const original = patches(params);
  return original.length > 0 && (params === current || isDeepStrictEqual(original, patches(current)));
}

/** Only a complete update with native hunk ranges can serve as reversible
 * evidence. The A service also proves the entire reverse equals the preimage. */
function reversibleEdits(patch: Patch) {
  if (patch.kind !== 'update' || patch.move != null) return;
  const lines = patch.diff.replace(/\r\n/g, '\n').split('\n');
  if (lines.at(-1) === '') lines.pop();
  const edits = [];
  let i = lines[0]?.startsWith('--- ') && lines[1]?.startsWith('+++ ') ? 2 : 0;
  while (i < lines.length) {
    const header = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(lines[i++]);
    if (!header) return;
    const prior = [], next = [];
    while (i < lines.length && !lines[i].startsWith('@@')) {
      const line = lines[i++];
      if (!/^[+ -]/.test(line)) return;
      if (line[0] !== '+') prior.push(line.slice(1));
      if (line[0] !== '-') next.push(line.slice(1));
    }
    if (prior.length !== Number(header[1] ?? 1) || next.length !== Number(header[2] ?? 1)) return;
    edits.push({ old_string: prior.join('\n'), new_string: next.join('\n') });
  }
  return edits.length ? edits : undefined;
}

/** Translate live paired native file items into A's existing tool evidence.
 * History and terminal-only snapshots deliberately have no path through here. */
export class CodexEdits {
  private readonly undoHandler: UndoFileHandler;
  private readonly snapshots = new WeakMap<ChatBinding, Map<string, string>>();

  constructor(private readonly undo: FileUndoService, private readonly diff: DiffService) {
    this.undoHandler = new UndoFileHandler(undo);
  }

  observe(binding: ChatBinding, event: Record<string, unknown>) {
    const { turnId, payload, kind } = event;
    const replacement = kind === 'item/fileChange/patchUpdated';
    const itemId = replacement && isRecord(payload) ? payload.itemId : event.itemId;
    if (!binding.sessionId || event.threadId !== binding.sessionId || !isRecord(payload)
      || typeof turnId !== 'string' || !turnId || typeof itemId !== 'string' || !itemId) return;
    const approval = kind === 'interactionRequested' && payload.method === 'item/fileChange/requestApproval';
    if (!approval && !replacement && kind !== 'fileChangeUpdated') return;
    const item = approval ? payload.params : replacement ? payload : payload.item;
    if (!isRecord(item) || (!approval && !replacement && item.id !== itemId)) return;
    const complete = !approval && payload.authoritative === true;
    const changes = patches(item);
    const key = JSON.stringify([turnId, itemId]);
    const receipts = this.snapshots.get(binding) ?? new Map<string, string>();
    this.snapshots.set(binding, receipts);
    const digest = createHash('sha256').update(JSON.stringify(changes)).digest('hex');
    if (receipts.has(key) && receipts.get(key) !== digest) {
      // Never issue fresh undo rights for a patch changed after preview.
      receipts.set(key, '');
      return;
    }
    if (complete) {
      const previous = receipts.get(key);
      receipts.delete(key);
      if (item.status !== 'completed' || previous !== digest) return;
    } else {
      if (item.status === 'completed' || receipts.has(key)) return;
      if (!changes.length || receipts.size >= 256) return;
      receipts.set(key, digest);
    }
    changes.forEach((patch, index) => {
      const edits = reversibleEdits(patch);
      if (!edits) return;
      const block = complete ? { type: 'tool_result', tool_use_id: itemId, is_error: false }
        : { type: 'tool_use', id: itemId, name: 'MultiEdit', input: { file_path: patch.filePath, edits } };
      this.undo.observe({
        webview: binding.page.view, provider: 'codex', sessionId: binding.sessionId,
        requestId: JSON.stringify([turnId, itemId, digest, index]),
      }, { type: complete ? 'user' : 'assistant', message: { content: [block] } });
    });
  }

  clear(binding: ChatBinding) {
    this.snapshots.delete(binding);
  }

  async handle(message: BridgeMessage, binding: ChatBinding, data: Record<string, unknown>) {
    if (message.event === 'show_editable_diff') {
      if (typeof data.filePath !== 'string') return false;
      await this.diff.showFileChangeDiff(message.content, message.webview);
      return true;
    }
    if (data.provider !== 'codex' || !binding.sessionId || data.sessionId !== binding.sessionId
      || binding.status !== 'Idle' || binding.codexArchived || binding.cancelTransition
      || typeof data.requestId !== 'string' || !data.requestId) {
      const type = message.event === 'undo_file_changes' ? 'undo_file_result' : 'undo_all_file_result';
      postJson(message.webview, type, {
        requestId: typeof data.requestId === 'string' ? data.requestId : undefined, success: false,
        status: 'conflict', error: 'Wait for the current turn and review this change in its original chat.',
      });
      return false;
    }
    return this.undoHandler.handle(message);
  }
}
