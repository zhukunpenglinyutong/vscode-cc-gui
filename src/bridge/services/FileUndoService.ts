import * as vscode from 'vscode';
import { isRecord, isUndoOperation, UndoConflict } from './fileUndoPlan';
import { captureUndoTarget, replaceText } from './fileUndoTarget';
import { FileUndoEvidence } from './fileUndoEvidence';

interface UndoScope {
  webview: vscode.Webview;
  sessionId: string;
  provider: string;
}

type FileResult = {
  filePath: string;
  success: boolean;
  status: 'success' | 'conflict' | 'failed';
  error?: string;
};

function failure(filePath: string, error: unknown): FileResult {
  if (error instanceof UndoConflict) {
    return { filePath, status: 'conflict', success: false, error: error.message };
  }
  return { filePath, status: 'failed', success: false, error: 'Undo failed. Check file access and review the diff.' };
}

async function moveToTrash(target: string): Promise<boolean> {
  try {
    await vscode.workspace.fs.delete(vscode.Uri.file(target), { recursive: false, useTrash: true });
    return true;
  } catch {
    // A trash error is final. Never retry with permanent deletion.
    return false;
  }
}

export class FileUndoService {
  private readonly evidence = new FileUndoEvidence();
  private readonly busy = new Set<string>();

  constructor(private readonly getCwd: (webview: vscode.Webview) => string) {}

  observe(source: Parameters<FileUndoEvidence['observe']>[0] & { webview: vscode.Webview }, message: unknown) {
    this.evidence.observe(source, message, this.getCwd(source.webview));
  }

  async undo(scope: UndoScope, file: unknown): Promise<FileResult> {
    if (!isRecord(file) || typeof file.filePath !== 'string' || !file.filePath.trim()) {
      return failure('', new UndoConflict('Missing file path.'));
    }
    const { filePath, status, operations } = file;
    try {
      if (status !== 'A' && status !== 'M') throw new UndoConflict('Unsupported file change.');
      if (status === 'A' && vscode.env?.remoteName) {
        throw new UndoConflict('Cannot verify trash support in a remote workspace. Review the file manually.');
      }
      const snapshot = await captureUndoTarget(filePath, () => this.getCwd(scope.webview));
      const { target, content, verify } = snapshot;
      if (this.busy.has(target)) throw new UndoConflict('Undo in progress.');
      if (!Array.isArray(operations) || !operations.every(isUndoOperation)) {
        throw new UndoConflict('Missing tool data. Review the diff.');
      }
      const restored = this.evidence.plan(scope, snapshot, operations, status === 'A');
      this.busy.add(target);
      try {
        if (status === 'A') {
          if (operations.length !== 1 || content !== operations[0].newString) {
            throw new UndoConflict('Cannot confirm the original creation. Review the file manually.');
          }
          verify();
          if (!await moveToTrash(target)) {
            return {
              filePath, status: 'failed', success: false,
              error: 'Could not move the file to the trash. Review it manually.',
            };
          }
        } else {
          await replaceText(target, restored, verify);
        }
        this.evidence.forget(scope, target);
        return { filePath, status: 'success', success: true };
      } finally {
        this.busy.delete(target);
      }
    } catch (error) {
      return failure(filePath, error);
    }
  }
}
