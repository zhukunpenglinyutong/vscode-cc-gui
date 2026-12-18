import * as vscode from 'vscode';
import { evidenceOwner } from './PageChannel';
import { isRecord, isUndoOperation, UndoConflict } from './fileUndoPlan';
import { captureUndoTarget, replaceText } from './fileUndoTarget';
import { FileUndoEvidence } from './fileUndoEvidence';
import type { ChatBinding } from './ChatSessions';

interface UndoScope {
  webview: vscode.Webview;
  sessionId: string;
  provider: string;
  binding?: ChatBinding;
}

function verifySession({ webview, provider, sessionId, binding }: UndoScope) {
  if (!binding) return;
  if (binding.page.view !== webview || binding.provider !== provider || binding.sessionId !== sessionId
    || binding.status !== 'Idle' || binding.codexArchived || binding.followUpId || binding.cancelTransition
    || !vscode.workspace.isTrusted) {
    throw new UndoConflict('Wait for the current turn and review this change in its original chat.');
  }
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
    const owner = evidenceOwner(source.webview);
    if (owner) this.evidence.observe({ ...source, webview: owner }, message, this.getCwd(source.webview));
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
      const owner = evidenceOwner(scope.webview);
      const stale = () => new UndoConflict('Session changed. Review the diff in the current chat.');
      if (!owner) throw stale();
      verifySession(scope);
      const receipt = { provider:scope.provider, sessionId:scope.sessionId, webview:owner };
      const snapshot = await captureUndoTarget(filePath, () => this.getCwd(scope.webview));
      const { target, content } = snapshot;
      const verify = () => {
        verifySession(scope);
        if (evidenceOwner(scope.webview) !== owner) throw stale();
        snapshot.verify();
      };
      if (this.busy.has(target)) throw new UndoConflict('Undo in progress.');
      if (!Array.isArray(operations) || !operations.every(isUndoOperation)) {
        throw new UndoConflict('Missing tool data. Review the diff.');
      }
      const restored = this.evidence.plan(receipt, snapshot, operations, status === 'A');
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
        this.evidence.forget(receipt, target);
        return { filePath, status: 'success', success: true };
      } finally {
        this.busy.delete(target);
      }
    } catch (error) {
      return failure(filePath, error);
    }
  }
}
