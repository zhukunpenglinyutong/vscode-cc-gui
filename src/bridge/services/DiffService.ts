import { execFile } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { promisify } from 'util';
import { randomUUID } from 'crypto';
import { isRecord, isUndoOperation, reverseEdits, type UndoOperation } from './fileUndoPlan';
import { resolveUndoTarget } from './fileUndoTarget';
import * as vscode from 'vscode';
import { relativePathInside } from '../pathUtils';

const execFileAsync = promisify(execFile);

/** Temp dir for diff buffers — never write .ccg-* into the workspace (pollutes git). */
const CCG_DIFF_TEMP_DIR = path.join(os.tmpdir(), 'cc-gui-diff');

export class DiffService {
  private readonly snapshots = new Map<string, string>();

  /**
   * @param getBaseDir Effective working directory the AI daemon operates in
   * (may differ from workspaceFolders[0] when the user configured a custom
   * working directory). Used to resolve relative paths and as git cwd.
   */
  constructor(
    private readonly getBaseDir: () => string,
    subscriptions: vscode.Disposable[],
  ) {
    subscriptions.push(
      vscode.workspace.registerTextDocumentContentProvider('ccgui-diff', {
        provideTextDocumentContent: uri => this.snapshots.get(uri.query),
      }),
      vscode.workspace.onDidCloseTextDocument(doc => {
        if (doc.uri.scheme === 'ccgui-diff') this.snapshots.delete(doc.uri.query);
      }),
    );
  }

  private snapshot(name: string, content: string) {
    const query = randomUUID();
    this.snapshots.set(query, content);
    return vscode.Uri.from({ scheme: 'ccgui-diff', path: '/' + name, query });
  }

  async showDiff(content: string): Promise<void> {
    try {
      const data = this.safeJson<any>(content, {});
      const filePath = String(data.filePath ?? '');
      const oldContent = data.oldContent ?? '';
      const newContent = data.newContent ?? '';
      const title = data.title ?? path.basename(filePath);

      const oldUri = await this.writeTempDiffFile(filePath, 'old', oldContent);
      const newUri = await this.writeTempDiffFile(filePath, 'new', newContent);
      await vscode.commands.executeCommand('vscode.diff', oldUri, newUri, title);
    } catch {
      // Diff preview is best-effort; ai-bridge keeps the source file-change data.
    }
  }

  /** Use immutable documents on both sides, including for stale or unverified edits. */
  async showFileChangeDiff(content: string): Promise<void> {
    const data = this.safeJson<unknown>(content, null);
    if (!isRecord(data) || typeof data.filePath !== 'string') return;
    try {
      const filePath = resolveUndoTarget(data.filePath, this.baseDir());
      const name = path.basename(filePath);
      const editor = vscode.workspace.textDocuments.find(doc =>
        doc.uri.scheme === 'file' && doc.uri.fsPath === filePath);
      const current = editor?.getText() ?? await this.readFileIfExists(filePath);
      const operations: unknown[] = Array.isArray(data.operations) ? data.operations : [];
      let before = '';
      let label = 'New file';
      if (data.status !== 'A') {
        try {
          before = reverseEdits(current, operations);
          label = 'Before edits';
        } catch {
          // HEAD is only an alternative comparison. Never restore a file from it.
          const head = await this.gitShowHeadFile(filePath);
          const snippets = operations.filter(isUndoOperation).map(op => op.newString).join('\n…\n');
          before = head ?? snippets;
          label = head !== null ? 'HEAD' : 'Recorded snippets';
          if (head === null && !snippets.trim()) {
            await vscode.window.showTextDocument(this.snapshot(name, current));
            vscode.window.showWarningMessage('No previous text available. Showing a read-only snapshot.');
            return;
          }
        }
      }
      await vscode.commands.executeCommand(
        'vscode.diff', this.snapshot(name, before), this.snapshot(name, current),
        name + ' (' + label + ' ↔ Current)',
      );
    } catch {
      vscode.window.showWarningMessage('Cannot display this diff. Check that the file is in the workspace.');
    }
  }

  async showInteractiveDiff(content: string, webview: vscode.Webview): Promise<void> {
    try {
      const data = this.safeJson<any>(content, {});
      const filePath = String(data.filePath ?? '');
      const newContents = String(data.newFileContents ?? data.newContent ?? '');
      const isNewFile = data.isNewFile === true;
      const title = data.tabName ?? `${path.basename(filePath)} (proposed)`;

      if (isNewFile) {
        const action = await vscode.window.showInformationMessage(
          `AI wants to create: ${path.basename(filePath)}`,
          'Create File',
          'Cancel',
        );
        if (action === 'Create File') {
          await vscode.workspace.fs.writeFile(vscode.Uri.file(filePath), Buffer.from(newContents, 'utf8'));
          await vscode.window.showTextDocument(vscode.Uri.file(filePath));
          webview.postMessage({ type: 'diff_applied', content: JSON.stringify({ filePath, applied: true }) });
        }
        return;
      }

      // Left = real file on disk; right = proposed content in OS temp (not workspace)
      const oldUri = vscode.Uri.file(filePath);
      const newUri = await this.writeTempDiffFile(filePath, 'proposed', newContents);

      await vscode.commands.executeCommand('vscode.diff', oldUri, newUri, title);

      const action = await vscode.window.showInformationMessage(
        `Apply changes to ${path.basename(filePath)}?`,
        'Apply',
        'Reject',
      );

      try {
        await vscode.workspace.fs.delete(newUri, { useTrash: false });
      } catch {
        // Ignore cleanup failures for temporary diff buffers.
      }

      if (action === 'Apply') {
        await vscode.workspace.fs.writeFile(vscode.Uri.file(filePath), Buffer.from(newContents, 'utf8'));
        webview.postMessage({ type: 'diff_applied', content: JSON.stringify({ filePath, applied: true }) });
      } else {
        webview.postMessage({ type: 'diff_applied', content: JSON.stringify({ filePath, applied: false }) });
      }
    } catch {
      // Keep the legacy behavior: failed preview generation should not interrupt streaming.
    }
  }

  async showEditDiff(_event: string, content: string): Promise<void> {
    try {
      const data = this.safeJson<any>(content, {});
      const filePath = String(data.filePath ?? '');
      const originalContent = await this.readFileIfExists(filePath);

      let newContent = originalContent;
      const edits: UndoOperation[] = Array.isArray(data.edits)
        ? data.edits
        : data.oldString !== undefined
          ? [{ oldString: data.oldString, newString: data.newString, replaceAll: data.replaceAll }]
          : [];

      for (const edit of edits) {
        const oldString = typeof edit.oldString === 'string' ? edit.oldString : '';
        const newString = typeof edit.newString === 'string' ? edit.newString : '';
        if (edit.replaceAll) {
          newContent = newContent.split(oldString).join(newString);
        } else {
          newContent = newContent.replace(oldString, newString);
        }
      }

      const title = data.title ?? `${path.basename(filePath)} (edit preview)`;
      // Left = current file; right = preview after ops (temp outside workspace)
      const oldUri = vscode.Uri.file(filePath);
      const newUri = await this.writeTempDiffFile(filePath, 'preview', newContent);
      await vscode.commands.executeCommand('vscode.diff', oldUri, newUri, title);
    } catch {
      // Keep edit previews non-fatal, matching the IDEA bridge behavior.
    }
  }

  /** Read file content at HEAD, or null if unavailable. */
  private async gitShowHeadFile(filePath: string): Promise<string | null> {
    const baseDir = this.baseDir();
    if (!baseDir) return null;
    // Tolerate case-only differences (Windows drive letter, macOS FS) — a
    // case-sensitive path.relative would report the file as outside the base.
    const rel = relativePathInside(baseDir, filePath);
    if (!rel) return null;
    try {
      await execFileAsync('git', ['rev-parse', '--is-inside-work-tree'], {
        cwd: baseDir,
        timeout: 10_000,
      });
      const { stdout } = await execFileAsync('git', ['show', `HEAD:${rel.replace(/\\/g, '/')}`], {
        cwd: baseDir,
        timeout: 30_000,
        maxBuffer: 20 * 1024 * 1024,
        encoding: 'utf8',
      });
      return typeof stdout === 'string' ? stdout : String(stdout ?? '');
    } catch {
      return null;
    }
  }

  /** Effective working directory of the daemon, falling back to workspace folder[0]. */
  private baseDir(): string {
    const dir = this.getBaseDir() || vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || '';
    return dir ? path.resolve(dir) : '';
  }

  /**
   * Write a diff buffer under the OS temp directory (not the workspace).
   * Previous implementation wrote `${filePath}.ccg-before/after` inside the
   * project, which appeared as untracked files in Source Control.
   */
  private async writeTempDiffFile(
    sourceFilePath: string,
    role: string,
    content: string,
  ): Promise<vscode.Uri> {
    await fs.promises.mkdir(CCG_DIFF_TEMP_DIR, { recursive: true });
    const base = path.basename(sourceFilePath) || 'file';
    // Original filename LAST so the extension survives for syntax highlighting
    // (previously `.ccg-diff` was the final extension → no language mode).
    const stamp = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const tempName = `ccg-${role}-${stamp}-${base}`;
    const tempPath = path.join(CCG_DIFF_TEMP_DIR, tempName);
    const uri = vscode.Uri.file(tempPath);
    await vscode.workspace.fs.writeFile(uri, Buffer.from(content ?? '', 'utf8'));
    return uri;
  }

  private async readFileIfExists(filePath: string): Promise<string> {
    if (!filePath || !fs.existsSync(filePath)) return '';
    return fs.readFileSync(filePath, 'utf8');
  }

  private safeJson<T>(content: string, fallback: T): T {
    try {
      return JSON.parse(content) as T;
    } catch {
      return fallback;
    }
  }
}
