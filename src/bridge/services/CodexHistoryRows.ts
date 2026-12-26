import { realpathSync } from 'fs';
import { isAbsolute } from 'path';
import { isGuardianReviewThread } from '../../../ai-bridge/services/codex/codex-thread-visibility.js';
import { inWorkspace } from './ClaudeRuntime';
import { workspaceImageLoader } from './ClaudeHistoryImages';
import { mediaTypeForImagePath } from './claudeImageRestore';
import { normalizeCodexUserTextForHistory } from './codexHistoryUserText';
import { isRecord } from './fileUndoPlan';
import { isValidSessionId } from './historyEntrypoint';

type Data = Record<string, unknown>;

export function nativeId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 256 && isValidSessionId(value);
}

export function threadInProject(value: unknown, root: string) {
  if (!isRecord(value) || !nativeId(value.id) || typeof value.cwd !== 'string'
      || !isAbsolute(value.cwd) || isGuardianReviewThread(value)) return;
  let cwd: string;
  try {
    cwd = realpathSync(value.cwd);
    if (!inWorkspace(realpathSync(root), cwd)) return;
  } catch {
    // A stale or unresolved working directory cannot authorize resume.
    return;
  }
  const name = [value.customTitle, value.name, value.title, value.preview, value.summary]
    .find((v): v is string => typeof v === 'string' && !!v.trim());
  const type = isRecord(value.status) ? value.status.type : value.status;
  const path = typeof value.path === 'string' ? value.path : undefined;
  const status = typeof type === 'string' ? { type } : undefined;
  const updatedAt = validTime(value.updatedAt ?? value.updated_at ?? value.createdAt ?? value.created_at);
  return {
    id: value.id, cwd, path, status, updatedAt,
    archived: value.archived === true || !!path && /(?:^|[\\/])archived_sessions[\\/]/.test(path),
    name: name && normalizeCodexUserTextForHistory(name).slice(0, 256) || value.id,
    historyMode: typeof value.historyMode === 'string' ? value.historyMode : undefined,
    model: typeof value.model === 'string' && /^[^\s\x00-\x1F]{1,256}$/.test(value.model) ? value.model : undefined,
    isFavorited: value.isFavorited === true,
    favoritedAt: typeof value.favoritedAt === 'number' ? value.favoritedAt : undefined,
  };
}

function validTime(value: unknown) {
  const time = typeof value === 'string' ? Date.parse(value)
    : typeof value === 'number' ? value * (value < 1e12 ? 1000 : 1) : NaN;
  if (Number.isFinite(time) && Math.abs(time) <= 8.64e15) return new Date(time).toISOString();
}

function image(block: Data, root: string | undefined, inserted: boolean) {
  // Text-only repository previews never read files in another checkout.
  if (!root) return;
  if (block.type === 'localImage' || block.type === 'local_image') {
    if (typeof block.path !== 'string') return;
    // A steered upload's path belonged to a temporary directory that was
    // removed at turn end. Never reopen it or expose that path on replay.
    if (inserted) {
      const mediaType = mediaTypeForImagePath(block.path);
      return { type:'attachment', fileName:'image.' + mediaType.slice(6), mediaType };
    }
    return workspaceImageLoader(root)(block.path) ?? { type: 'text', text: block.path };
  }
  if (block.type !== 'image' && block.type !== 'input_image') return;
  const url = block.url ?? block.image_url;
  const match = typeof url === 'string' && /^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/]+=*)$/i.exec(url);
  return match ? { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } } : undefined;
}

function projectedRaw(raw: unknown, id: string) {
  if (!isRecord(raw) || raw.codexThreadId !== id || (raw.type !== 'assistant' && raw.type !== 'user')
      || !isRecord(raw.message) || raw.message.role !== raw.type || !Array.isArray(raw.message.content)
      || !raw.message.content.every(isRecord)) throw new Error('Invalid Codex message identity');
  const { type, clientMessageId, codexItemId, codexThreadId, codexTurnId, uuid, codexItemType, codexPhase,
    codexAuthoritative, codexSnapshot, isCompactSummary, summarizeMetadata } = raw;
  if (![clientMessageId, codexItemId, codexTurnId, uuid, codexItemType, codexPhase]
    .every(key => key == null || typeof key === 'string')) throw new Error('Invalid native item');
  const blocks = raw.message.content;
  if (blocks.some(block => typeof block.type !== 'string')) throw new Error('Unknown message block');
  const steerId = type === 'user' && raw.steered === true && typeof raw.steerId === 'string'
    && clientMessageId === raw.steerId && !blocks.some(block => block.type === 'tool_result') ? raw.steerId : undefined;
  return { type, ...(steerId && { steered: true, steerId }), clientMessageId, codexItemId, codexThreadId, codexTurnId, uuid, codexItemType, codexPhase,
    codexAuthoritative, codexSnapshot, isCompactSummary, summarizeMetadata, historySource: 'native',
    message: { role: type, content: blocks } };
}

export function fileReceipts(items: unknown, threadId: string) {
  if (!Array.isArray(items)) throw new Error('Missing file history');
  return items.map(item => {
    const raw = projectedRaw(item, threadId);
    const [block] = raw.message.content;
    const valid = raw.type === 'assistant'
      ? block?.type === 'tool_use' && typeof block.name === 'string' && isRecord(block.input)
      : block?.type === 'tool_result' && typeof block.tool_use_id === 'string' && block.is_error === false;
    if (!valid || raw.message.content.length !== 1) throw new Error('Invalid file receipt');
    return raw;
  });
}

/** The app-server has already applied its privacy index and projected tool receipts.
 * Only display rows cross this boundary. They never enter live tool or approval handlers. */
export function codexHistoryRows(rows: unknown, id: string, root: string | undefined) {
  if (!Array.isArray(rows)) throw new Error('Missing Codex messages');
  const result: Data[] = [];
  for (const row of rows) {
    if (!isRecord(row)) throw new Error('Malformed Codex projection');
    const projected = projectedRaw(row.raw, id);
    if (row.type !== projected.type) throw new Error('Invalid Codex role');
    const blocks = projected.message.content;
    const prompt = row.type === 'user' && !blocks.some(block => block.type === 'tool_result');
    const text = blocks.flatMap(block => typeof block.text === 'string' && ['text','input_text','output_text'].includes(String(block.type))
      ? [block.text] : []).join('\n');
    const content = prompt ? normalizeCodexUserTextForHistory(text, projected.steerId) : text;
    const visible = prompt ? blocks.map(block => image(block, root, projected.steered === true)).filter(Boolean) : blocks;
    if (prompt && content) visible.push({ type: 'text', text: content });
    if (!visible.length && prompt) continue;
    const raw = { ...projected, message: { role: row.type, content: visible } };
    result.push({ type: row.type, content, raw, ...(raw.steered && { steered: true, steerId: raw.steerId }), timestamp: validTime(row.timestamp) });
  }
  return result;
}
