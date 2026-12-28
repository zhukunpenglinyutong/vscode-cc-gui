import type { QueuedMessage } from '../webview/src/hooks/useMessageQueue';
import type { ClaudeMessage } from '../webview/src/types';
import { isRecord, isAttachment, readPageState, savePageState, type QueueEdit } from './pageState';

function isClientId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 200;
}

function validDraft(item: Record<string, unknown>, content: string) {
  if (item.draftContent !== undefined && typeof item.draftContent !== 'string') return false;
  for (const map of [item.quotes, item.fileReferences, item.draftFileReferences]) {
    if (map !== undefined && (!isRecord(map) || !Object.values(map).every(text => typeof text === 'string'))) return false;
  }
  if (item.draftFileSpans === undefined) return true;
  if (!Array.isArray(item.draftFileSpans)) return false;
  const draft = item.draftContent ?? content;
  let end = 0;
  for (const span of item.draftFileSpans) {
    if (!isRecord(span) || typeof span.offset !== 'number' || !Number.isSafeInteger(span.offset)
      || span.offset < end || typeof span.absolutePath !== 'string' || typeof span.displayPath !== 'string'
      || !draft.startsWith('@' + span.displayPath, span.offset)) return false;
    end = span.offset + 1 + span.displayPath.length;
  }
  return true;
}

export function isQueueRow(item: unknown): item is QueuedMessage {
  if (!isRecord(item) || !isClientId(item.id)
    || typeof item.content !== 'string' || !Number.isSafeInteger(item.queuedAt)) return false;
  if (item.attachments !== undefined && (!Array.isArray(item.attachments) || !item.attachments.every(isAttachment))) return false;
  if (!validDraft(item, item.content)) return false;
  for (const flag of [item.dispatching, item.manual, item.blocksFollowing, item.verifyPending]) {
    if (flag !== undefined && typeof flag !== 'boolean') return false;
  }
  if (item.error !== undefined && typeof item.error !== 'string') return false;
  if (item.fileTags !== undefined && (!Array.isArray(item.fileTags) || !item.fileTags.every((tag: unknown) =>
    isRecord(tag) && typeof tag.displayPath === 'string' && typeof tag.absolutePath === 'string'))) return false;
  if (item.skills !== undefined && (!Array.isArray(item.skills) || !item.skills.every((skill: unknown) =>
    isRecord(skill) && isClientId(skill.name) && typeof skill.path === 'string' && !!skill.path))) return false;
  if (item.steerTarget !== undefined && (!isRecord(item.steerTarget) || !isClientId(item.steerTarget.turnId)
    || !isClientId(item.steerTarget.runtimeSessionEpoch))) return false;
  if (item.steerAttemptId !== undefined && item.steerAttemptId !== item.steerId) return false;
  if (item.steerReason !== undefined && typeof item.steerReason !== 'string') return false;
  if (item.steerId !== undefined && (typeof item.steerId !== 'string' || !item.steerId
    || typeof item.steerSession !== 'string')) return false;
  return item.status === undefined || item.status === 'queued' || item.status === 'sending' || item.status === 'steered-failed' || item.status === 'steered-unconfirmed'
    || (item.status === 'steering' && !!item.steerId);
}

// A new realm cannot know whether a send made it to the SDK. Require a
// deliberate send or edit after reload. The owner's transcript retires a
// matching handoff if it did make it, without comparing user text.
export function recoverQueue(): QueuedMessage[] {
  if (!window.__ccguiPageState) return [];
  const { queue, handoff } = readPageState();
  const items = Array.isArray(queue) ? queue.filter(isQueueRow) : [];
  if (isQueueRow(handoff)) items.unshift(handoff);
  const seen = new Set<string>();
  return items.filter(item => !seen.has(item.id) && seen.add(item.id))
    .map(item => ({ ...item, ...(item.steerId && { steerAttemptId: item.steerId }), status: item.status === 'sending' ? undefined : item.status, manual: true }));
}

// This identity belongs to the edited draft only. A background response
// enqueued independently of the composer must never consume it.
export function takeQueueEdit(): QueueEdit | undefined {
  if (!window.__ccguiPageState) return;
  const { queueEdit } = readPageState();
  if (!queueEdit) return;
  savePageState({ queueEdit: null });
  if (!isRecord(queueEdit)) return;
  const { id, queuedAt, index } = queueEdit;
  if (isClientId(id)
    && typeof queuedAt === 'number' && Number.isSafeInteger(queuedAt)
    && typeof index === 'number' && Number.isSafeInteger(index) && index >= 0) {
    return { id, queuedAt, index };
  }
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
