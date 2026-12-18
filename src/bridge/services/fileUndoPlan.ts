export type UndoOperation = {
  oldString: string;
  newString: string;
  replaceAll?: boolean;
  toolUseId?: string;
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isUndoOperation(value: unknown): value is UndoOperation {
  return isRecord(value)
    && typeof value.oldString === 'string'
    && typeof value.newString === 'string'
    && (value.replaceAll === undefined || typeof value.replaceAll === 'boolean')
    && (value.toolUseId === undefined || typeof value.toolUseId === 'string');
}

export class UndoConflict extends Error {}

/** Never skip an operation. A missing or ambiguous match invalidates the whole file. */
export function reverseEdits(current: string, operations: readonly unknown[]): string {
  if (!operations.length) throw new UndoConflict('No reversible edits. Review the diff.');
  const bom = current.startsWith('\uFEFF') ? '\uFEFF' : '';
  let text = current.slice(bom.length);
  const crlf = text.includes('\r\n');
  const mixed = crlf && /(^|[^\r])\n/.test(text);
  const adapt = (value: string) => value.replace(/\r?\n/g, crlf ? '\r\n' : '\n');

  for (let i = operations.length - 1; i >= 0; --i) {
    const op = operations[i];
    if (!isUndoOperation(op) || !op.oldString.trim() || !op.newString.trim()) {
      throw new UndoConflict('Missing original or replacement text. Review the diff.');
    }
    if (mixed && (op.oldString.includes('\n') || op.newString.includes('\n'))) {
      throw new UndoConflict('Mixed line endings. Review the diff.');
    }
    const replacement = adapt(op.newString);
    const original = adapt(op.oldString);
    const at = text.indexOf(replacement);
    if (at < 0 || replacement === original) {
      throw new UndoConflict('The edit no longer matches. Review the diff.');
    }
    if (at !== text.lastIndexOf(replacement)) {
      throw new UndoConflict('The edit matches multiple locations. Review the diff.');
    }
    text = text.slice(0, at) + original + text.slice(at + replacement.length);
  }
  if (bom + text === current) throw new UndoConflict('No net change to undo.');
  return bom + text;
}
