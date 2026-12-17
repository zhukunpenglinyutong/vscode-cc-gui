import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { inWorkspace } from './ClaudeRuntime';
import { isRecord } from './fileUndoPlan';
import type { ReviewSnapshot } from './reviewSelection';

type Session = { provider: string; sessionId: string; title: string; messages: Record<string, unknown>[] };
export type Export = Session | { reviews: ReviewSnapshot[] };
type Format = 'md' | 'json';

// Keep untrusted Markdown, HTML and external image URLs inert in a local preview.
function literal(text: string) {
  return text.split(/\r\n?|\n/).map(line => '    ' + line).join('\n');
}

function markdown(data: Export) {
  if ('reviews' in data) return ['# Markdown review', ...data.reviews.map(review => {
    const [item] = review.annotations;
    return ['## ' + review.path.replace(/[^\p{L}\p{N} ./_-]/gu, '_')
      + ' · ' + item.startLine + '–' + item.endLine,
      literal(item.selectedText), '**Comment**', literal(item.comment)].join('\n\n');
  })].join('\n\n');
  return ['# ' + data.provider + ' · ' + data.sessionId, literal(data.title), ...data.messages.map(row => {
    const role = row.type === 'user' || row.type === 'assistant' ? row.type : 'event';
    const raw = isRecord(row.raw) && isRecord(row.raw.message) ? row.raw.message.content : undefined;
    const parts = Array.isArray(raw) ? raw.map((part: unknown) => {
      if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') return part.text;
      if (isRecord(part) && part.type === 'image') return '[Image — included in JSON only]';
      return JSON.stringify(part, null, 2);
    }) : [];
    const text = parts.length ? parts.join('\n') : typeof row.content === 'string' && row.content
      ? row.content : JSON.stringify(row, null, 2);
    return '## ' + role + '\n\n' + literal(text);
  })].join('\n\n');
}

function destination(uri: vscode.Uri, root: string, format: Format) {
  const file = uri.fsPath;
  const ext = path.extname(file).toLowerCase();
  if (uri.scheme !== 'file' || !path.isAbsolute(file)
      || (ext !== '.' + format && !(format === 'md' && ext === '.markdown'))) return;
  const parent = fs.realpathSync(path.dirname(file));
  // Only a native chooser can grant a location outside the workspace. A link
  // inside the project must not silently redirect a workspace save elsewhere.
  if (inWorkspace(root, file) && !inWorkspace(fs.realpathSync(root), parent)) return;
  const target = path.join(parent, path.basename(file));
  if (vscode.workspace.textDocuments.some(doc => doc.uri.scheme === 'file'
      && (doc.uri.fsPath === file || doc.uri.fsPath === target))) return;
  if (!fs.lstatSync(target, { throwIfNoEntry: false })) return target;
}

/** Publish exclusively, including if another writer creates the destination
 * during the save. Neither a failed export nor a retry replaces an old file. */
async function publish(target: string, contents: string, current: () => boolean) {
  const temp = path.join(path.dirname(target), '.ccgui-export-' + randomUUID());
  const handle = await fs.promises.open(temp, 'wx', 0o600);
  const ownsTemp = () => {
    const file = fs.fstatSync(handle.fd);
    const staged = fs.lstatSync(temp, { throwIfNoEntry: false });
    return staged?.dev === file.dev && staged.ino === file.ino;
  };
  try {
    await handle.writeFile(contents, 'utf8');
    if (!current() || !ownsTemp()) throw new Error('stale');
    fs.linkSync(temp, target);
  } finally {
    try { if (ownsTemp()) fs.unlinkSync(temp); }
    finally { await handle.close(); }
  }
}

export async function saveExport(data: Export, workspace: string, current: () => boolean, format?: Format) {
  const name = 'reviews' in data ? 'ccgui-review' : 'ccgui-' + data.provider + '-' + data.sessionId.slice(0, 12);
  const chosen = format ?? (await vscode.window.showQuickPick([
    { label: 'Markdown', format: 'md', detail: 'Text and tools. Use JSON to include original image data.' },
    { label: 'JSON', format: 'json', detail: 'Full snapshot, including attachments when available.' },
  ], { title: 'Export ' + name, ignoreFocusOut: true }))?.format;
  if (chosen !== 'json' && chosen !== 'md') return 'cancelled';
  if (!current()) return 'stale';
  const uri = await vscode.window.showSaveDialog({
    title: 'Export to a new file',
    filters: chosen === 'json' ? { JSON: ['json'] } : { Markdown: ['md', 'markdown'] },
    defaultUri: vscode.Uri.file(path.join(workspace, name + '.' + chosen)),
  });
  if (!uri) return 'cancelled';
  if (!current()) return 'stale';
  const target = destination(uri, workspace, chosen);
  if (!target) return 'conflict';
  const text = chosen === 'json' ? JSON.stringify({ ...data, exportedAt: new Date().toISOString() }, null, 2) : markdown(data);
  await publish(target, text + '\n', () => current() && destination(uri, workspace, chosen) === target);
  void vscode.window.showInformationMessage('CC GUI export saved.');
  return 'saved';
}
