import type { QueuedMessage } from '../webview/src/hooks/useMessageQueue';
import type { ClaudeMessage } from '../webview/src/types';
import { isRecord, isAttachment, readPageState } from './pageState';

function isRow(item: unknown): item is QueuedMessage {
  if (!isRecord(item) || typeof item.id !== 'string' || !item.id
    || typeof item.content !== 'string' || !Number.isSafeInteger(item.queuedAt)) return false;
  if (item.attachments !== undefined && (!Array.isArray(item.attachments) || !item.attachments.every(isAttachment))) return false;
  if (item.quotes !== undefined && (!isRecord(item.quotes)
    || !Object.values(item.quotes).every(text => typeof text === 'string'))) return false;
  if (item.fileTags !== undefined && (!Array.isArray(item.fileTags) || !item.fileTags.every((tag: unknown) =>
    isRecord(tag) && typeof tag.displayPath === 'string' && typeof tag.absolutePath === 'string'))) return false;
  if (item.steerId !== undefined && (typeof item.steerId !== 'string' || !item.steerId
    || typeof item.steerSession !== 'string')) return false;
  return item.status === undefined || item.status === 'queued' || item.status === 'steered-failed'
    || (item.status === 'steering' && !!item.steerId);
}

// A new realm cannot know whether a send made it to the SDK. Require a
// deliberate send or edit after reload. The owner's transcript retires a
// matching handoff if it did make it, without comparing user text.
export function recoverQueue(): QueuedMessage[] {
  if (!window.__ccguiPageState) return [];
  const { queue, handoff } = readPageState();
  const items = Array.isArray(queue) ? queue.filter(isRow) : [];
  if (isRow(handoff)) items.unshift(handoff);
  const seen = new Set<string>();
  return items.filter(item => !seen.has(item.id) && seen.add(item.id))
    .map(item => ({ ...item, manual: true }));
}

export function receivedHandoffs(queue: QueuedMessage[], messages: ClaudeMessage[]): string[] {
  const confirmed = new Set<string>();
  for (const message of messages) {
    if (message.type !== 'user' || message.isOptimistic || !isRecord(message.raw)) continue;
    const id = message.raw.clientMessageId;
    if (typeof id === 'string') confirmed.add(id);
  }
  return queue.filter(item => item.manual && confirmed.has(item.id)).map(item => item.id);
}
