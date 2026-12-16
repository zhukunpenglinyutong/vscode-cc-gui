import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import type { RuntimeProviderId } from '../types';
import { fileVersion, resolveUndoTarget } from './fileUndoTarget';
import { isRecord, reverseEdits, UndoConflict, type UndoOperation } from './fileUndoPlan';

interface Scope {
  webview: object;
  provider: string;
  sessionId: string;
}

interface Observation {
  webview: object;
  provider?: RuntimeProviderId;
  sessionId?: string;
  requestId: string;
}

interface Tool {
  path: string;
  target: string;
  digest: string;
  count: number;
  write: boolean;
  before?: string;
}

interface Receipt extends Tool {
  id: string;
  version: string;
  created: boolean;
  after: string;
}

function hash(input: string | Buffer) {
  return createHash('sha256').update(input).digest('hex');
}

function digest(operations: readonly UndoOperation[]): string {
  return hash(JSON.stringify(operations.map(op => [op.oldString, op.newString, op.replaceAll === true])));
}

function readEdit(value: unknown): UndoOperation | undefined {
  if (!isRecord(value)) return;
  const oldString = value.old_string ?? value.oldString ?? value.oldText;
  const newString = value.new_string ?? value.newString ?? value.newText;
  if (typeof oldString !== 'string' || typeof newString !== 'string') return;
  return { oldString, newString, replaceAll: (value.replace_all ?? value.replaceAll) === true };
}

const EDIT_NAMES = new Set(['edit', 'multiedit', 'edit_file', 'search_replace', 'str_replace', 'replace_string']);

function readTool(block: Record<string, unknown>, cwd: string): Tool | undefined {
  const input = block.input;
  if (!isRecord(input) || typeof block.name !== 'string') return;
  const filePath = input.file_path ?? input.filePath ?? input.path;
  if (typeof filePath !== 'string' || !filePath) return;
  // Codex fileChange summaries concatenate non-contiguous diff lines without context.
  // The apparent pair is intended for line counts and could match unrelated text.
  if (typeof block.id === 'string' && block.id.startsWith('codex_fc_')) return;
  const write = block.name === 'Write';
  if (!write && !EDIT_NAMES.has(block.name.toLowerCase().replace(/[ -]/g, '_'))) return;
  const operations = write
    ? [readEdit({ old_string: '', new_string: input.content })]
    : (Array.isArray(input.edits) ? input.edits : [input]).map(readEdit);
  if (!operations.length || !operations.every((op): op is UndoOperation => !!op)) return;
  // A Write is eligible only if the target was absent before the tool ran.
  const target = resolveUndoTarget(filePath, cwd, write);
  return {
    path: filePath, target, digest: digest(operations), count: operations.length, write,
    before: write ? undefined : hash(readFileSync(target)),
  };
}

function isCreation(result: unknown, tool: Tool): boolean {
  return isRecord(result) && result.type === 'create' && result.filePath === tool.path
    && typeof result.content === 'string'
    && digest([{ oldString: '', newString: result.content }]) === tool.digest;
}

function scopeKey(scope: Scope, target: string): string {
  return JSON.stringify([scope.provider, scope.sessionId, target]);
}

function putBounded<T>(map: Map<string, T>, key: string, value: T) {
  map.delete(key);
  map.set(key, value);
  if (map.size > 512) {
    const oldest = map.keys().next();
    if (!oldest.done) map.delete(oldest.value);
  }
}

/** Only the daemon's paired tool calls/results can mint receipts. Never replay history here. */
export class FileUndoEvidence {
  private readonly pending = new WeakMap<object, Map<string, Tool>>();
  private readonly confirmed = new WeakMap<object, Map<string, Receipt[]>>();

  observe(source: Observation, message: unknown, cwd: string) {
    if (!source.provider || !isRecord(message) || !isRecord(message.message)) return;
    const blocks = message.message.content;
    if (!Array.isArray(blocks) || message.isReplay === true) return;
    const sid = source.sessionId || message.session_id;
    if (!sid || typeof sid !== 'string' || (message.session_id && message.session_id !== sid)) return;
    const scope = { provider: source.provider, sessionId: sid, webview: source.webview };
    const pending = this.pending.get(scope.webview) ?? new Map<string, Tool>();
    this.pending.set(scope.webview, pending);
    for (const block of blocks) {
      if (!isRecord(block)) continue;
      const id = block.type === 'tool_use' ? block.id : block.tool_use_id;
      if (!id || typeof id !== 'string') continue;
      const key = JSON.stringify([source.requestId, scope.provider, sid, id]);
      try {
        if (message.type === 'assistant' && block.type === 'tool_use') {
          const tool = readTool(block, cwd);
          if (tool) putBounded(pending, key, tool);
        } else if (message.type === 'user' && block.type === 'tool_result') {
          const tool = pending.get(key);
          pending.delete(key);
          if (!tool || (block.is_error !== undefined && block.is_error !== false)) continue;
          const result = blocks.length === 1 ? message.tool_use_result ?? message.toolUseResult : undefined;
          this.confirm(scope, id, tool, result, cwd);
        }
      } catch {
        // Missing, unsafe, or inaccessible targets must not authorize a future undo.
        pending.delete(key);
      }
    }
  }

  private confirm(scope: Scope, id: string, tool: Tool, result: unknown, cwd: string) {
    const target = resolveUndoTarget(tool.path, cwd);
    const created = tool.write && scope.provider === 'claude' && isCreation(result, tool);
    if (target !== tool.target || (tool.write && !created)) return;
    const key = scopeKey(scope, target);
    const files = this.confirmed.get(scope.webview) ?? new Map<string, Receipt[]>();
    this.confirmed.set(scope.webview, files);
    const previous = created ? [] : files.get(key) ?? [];
    const receipt = { ...tool, id, created, target, version: fileVersion(target), after: hash(readFileSync(target)) };
    putBounded(files, key, [...previous.slice(-127), receipt]);
  }

  plan(
    scope: Scope,
    { target, version, content }: { target: string; version: string; content: string },
    operations: UndoOperation[],
    create: boolean,
  ) {
    const records = this.confirmed.get(scope.webview)?.get(scopeKey(scope, target));
    if (scope.provider === 'codex' && operations.some(op => op.toolUseId?.startsWith('codex_fc_'))) {
      throw new UndoConflict('Codex supplied a change summary without full patch context. Review the diff.');
    }
    const missing = create
      ? 'No verified creation record for this session. Review the file manually.'
      : 'No matching tool record for this session. Review the diff.';
    if (!records?.length || !operations.length) throw new UndoConflict(missing);
    if (records[records.length - 1].version !== version) {
      throw new UndoConflict('The file changed after the tool ran. Review the diff.');
    }
    let end = operations.length;
    for (let i = records.length - 1; end > 0; --i) {
      const record = records[i];
      if (!record || record.count > end || record.created !== create) throw new UndoConflict(missing);
      if (record.after !== hash(content)) throw new UndoConflict('The file changed. Review the diff.');
      const group = operations.slice(end - record.count, end);
      if (group.some(op => op.toolUseId !== record.id) || digest(group) !== record.digest) {
        throw new UndoConflict(missing);
      }
      if (!create) {
        // Delayed or skipped tools can report success for text that already existed.
        if (record.before === record.after) {
          throw new UndoConflict('No file change was observed during the tool call. Review the diff.');
        }
        content = reverseEdits(content, group);
        if (record.before !== hash(content)) {
          throw new UndoConflict('Other changes were made while the tool ran. Review the diff.');
        }
      }
      end -= record.count;
    }
    return content;
  }

  forget(scope: Scope, target: string) {
    this.confirmed.get(scope.webview)?.delete(scopeKey(scope, target));
  }
}
