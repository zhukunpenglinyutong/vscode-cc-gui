import { createHash, randomUUID } from 'crypto';
import { realpathSync, statSync } from 'fs';
import { relative, sep } from 'path';
import * as vscode from 'vscode';
import { inWorkspace } from './ClaudeRuntime';

// The upstream review envelope caps each selected fragment and comment at 32K.
const limit = 32_000;

export interface ReviewSnapshot {
  id: string;
  path: string;
  documentHash: string;
  documentVersion: number;
  annotations: [{
    id: string; revision: number; selectedText: string; sourceText: string;
    comment: string; startLine: number; endLine: number; status: string; precision: string;
  }];
}

function uniqueOffset(source: string, selected: string) {
  const start = source.indexOf(selected);
  return start >= 0 && start === source.lastIndexOf(selected) ? start : -1;
}

function checkedPath(document: vscode.TextDocument, root: string) {
  if (document.uri.scheme !== 'file' || document.languageId !== 'markdown'
    || document.isClosed || !vscode.workspace.isTrusted) return;
  const file = realpathSync(document.uri.fsPath);
  if (inWorkspace(root, file) && statSync(file).isFile()) return file;
}

/** Capture before either native prompt. An edit may move the exact selection,
 * but a duplicate in the old or new document makes such a move ambiguous. */
export function reviewSelection(editor: vscode.TextEditor | undefined) {
  if (!editor || editor.selection.isEmpty) return;
  const { document, selection } = editor;
  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (folder?.uri.scheme !== 'file') return;
  const root = realpathSync(folder.uri.fsPath);
  const file = checkedPath(document, root);
  if (!file) return;
  const relativePath = relative(root, file).split(sep).join('/');
  const selectedText = document.getText(selection);
  if (!selectedText.trim() || selectedText.length > limit) return;
  const initial = document.getText();
  const version = document.version;
  const offset = document.offsetAt(selection.start);

  function resolve(comment: string): ReviewSnapshot | undefined {
    if (!comment.trim() || comment.length > limit || file !== checkedPath(document, root)) return;
    const text = document.getText();
    const start = version === document.version || text === initial ? offset
      : uniqueOffset(initial, selectedText) === offset ? uniqueOffset(text, selectedText) : -1;
    if (start < 0 || !text.startsWith(selectedText, start)) return;
    const startLine = document.positionAt(start).line + 1;
    const endLine = document.positionAt(start + selectedText.length - 1).line + 1;
    return {
      id: randomUUID(), path: relativePath,
      documentHash: createHash('sha256').update(text).digest('hex'),
      documentVersion: document.version,
      annotations: [{ id: randomUUID(), revision: 1, selectedText, sourceText: selectedText,
        comment, startLine, endLine, status: 'attached', precision: 'exact' }],
    };
  }

  return { root, resolve, limit };
}
