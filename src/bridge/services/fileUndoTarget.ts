import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { randomUUID } from 'crypto';
import { UndoConflict } from './fileUndoPlan';

function inside(root: string, target: string) {
  const relative = path.relative(root, target);
  return relative !== '' && !path.isAbsolute(relative)
    && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function invalidPath(filePath: string) {
  try {
    const unsafe = /(^|[\\/])\.\.($|[\\/])|[\u0000-\u001f]/;
    return unsafe.test(filePath) || unsafe.test(decodeURIComponent(filePath));
  } catch {
    // Do not interpret a malformed escape as a different path.
    return true;
  }
}

/** Effective cwd resolves relative paths, but only workspace roots grant write access. */
export function resolveUndoTarget(filePath: string, cwd: string, creating = false): string {
  if (!filePath || invalidPath(filePath) || (!path.isAbsolute(filePath) && !path.isAbsolute(cwd))) {
    throw new UndoConflict('The workspace path is unavailable.');
  }
  const candidate = path.resolve(cwd, filePath);
  const target = creating
    ? path.join(fs.realpathSync(path.dirname(candidate)), path.basename(candidate))
    : fs.realpathSync(candidate);
  const allowed = vscode.workspace.workspaceFolders?.some(({ uri }) =>
    uri.scheme === 'file' && inside(fs.realpathSync(uri.fsPath), target));
  const stat = fs.lstatSync(candidate, { throwIfNoEntry: false });
  if (!allowed || (creating ? !!stat : !stat?.isFile() || stat.nlink !== 1)) {
    throw new UndoConflict('Undo requires a regular file inside the workspace.');
  }
  return target;
}

export function fileVersion(target: string): string {
  const stat = fs.statSync(target, { bigint: true });
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}

function editorVersion(target: string): string {
  const versions: [string, number][] = [];
  for (const doc of vscode.workspace.textDocuments) {
    if (doc.uri.scheme !== 'file') continue;
    const file = doc.uri.fsPath;
    if (file !== target && (!fs.existsSync(file) || fs.realpathSync(file) !== target)) continue;
    if (doc.isDirty) throw new UndoConflict('Unsaved edits. Review or save the document first.');
    versions.push([file, doc.version]);
  }
  return JSON.stringify(versions);
}

export async function captureUndoTarget(filePath: string, getCwd: () => string) {
  const target = resolveUndoTarget(filePath, getCwd());
  const document = editorVersion(target);
  const version = fileVersion(target);
  const bytes = await fs.promises.readFile(target);
  const content = bytes.toString('utf8');
  if (content.includes('\0') || !bytes.equals(Buffer.from(content))) {
    throw new UndoConflict('Cannot safely undo a binary or non-UTF-8 file.');
  }

  const verify = () => {
    if (resolveUndoTarget(filePath, getCwd()) !== target || editorVersion(target) !== document
      || fileVersion(target) !== version || !bytes.equals(fs.readFileSync(target))) {
      throw new UndoConflict('File or document changed during undo. Review the diff.');
    }
  };
  return { target, version, content, verify };
}

/** Stage before the last check. Keep the final comparison and replacement in one host turn. */
export async function replaceText(target: string, content: string, verify: () => void) {
  await fs.promises.access(target, fs.constants.W_OK);
  const temporary = path.join(path.dirname(target), '.ccgui-undo-' + randomUUID());
  const handle = await fs.promises.open(temporary, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(content, 'utf8');
      await handle.chmod(fs.statSync(target).mode & 0o777);
    } finally {
      await handle.close();
    }
    verify();
    fs.renameSync(temporary, target);
  } catch (error) {
    await fs.promises.rm(temporary, { force: true });
    throw error;
  }
}
