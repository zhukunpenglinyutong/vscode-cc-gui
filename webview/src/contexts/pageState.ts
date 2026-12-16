import type { ClaudeMessage } from '../types';
import type { Attachment } from '../components/ChatInputBox/types';
import type { QueuedMessage } from '../hooks/useMessageQueue';

declare global {
  interface Window {
    __CCGUI_DRAFT_CACHE_KEY__?: string;
    __ccguiPageState?: {
      getState(): unknown;
      setState(state: unknown): void;
    };
  }
}

interface ChatState {
  draft: string;
  attachments: Attachment[];
  queue: QueuedMessage[];
  dialogDrafts: Record<string, unknown>;
  model: Record<string, unknown>;
  sessionId: string | null;
  title: string | null;
  messages: ClaudeMessage[];
  loading: boolean;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

// A Webview can outlive its extension host. Never resume work from the previous
// host or borrow a second panel's cache, even if their native IDs are equal.
export function readPageState(root: unknown = window.__ccguiPageState?.getState()): Record<string, unknown> {
  const key = window.__CCGUI_DRAFT_CACHE_KEY__;
  if (!key || !isRecord(root) || !isRecord(root.ccguiChat) || root.ccguiChat.key !== key) return {};
  return root.ccguiChat;
}

export function savePageState(patch: Partial<ChatState>): void {
  const api = window.__ccguiPageState;
  const key = window.__CCGUI_DRAFT_CACHE_KEY__;
  if (!api || !key) return;
  const root = api.getState();
  const ccguiChat = { ...readPageState(root), ...patch, key };
  try {
    api.setState({ ...(isRecord(root) ? root : {}), ccguiChat });
  } catch {
    // Restoring the local preview is optional. Never log chat data on failure.
    console.warn('[Chat] Webview state unavailable');
  }
}

export function readPageText(field: 'draft' | 'sessionId' | 'title'): string | null {
  const value = readPageState()[field];
  return typeof value === 'string' ? value : null;
}

export function isAttachment(value: unknown): value is Attachment {
  return isRecord(value) && typeof value.id === 'string' && typeof value.fileName === 'string'
    && typeof value.mediaType === 'string' && typeof value.data === 'string';
}

export function remainingAttachments(current: Attachment[], submitted: Attachment[]): Attachment[] {
  return current.filter(file => !submitted.some(sent => sent.id === file.id));
}

export function readQueue(): QueuedMessage[] {
  const { queue } = readPageState();
  if (!Array.isArray(queue)) return [];
  return queue.filter((item: unknown): item is QueuedMessage =>
    isRecord(item) && typeof item.id === 'string' && typeof item.content === 'string'
    && typeof item.queuedAt === 'number' && Number.isFinite(item.queuedAt)
    && (item.unconfirmed === undefined || typeof item.unconfirmed === 'boolean')
    && (item.attachments === undefined || (Array.isArray(item.attachments) && item.attachments.every(isAttachment))));
}

export function readTranscript(): ClaudeMessage[] {
  const { messages } = readPageState();
  if (!Array.isArray(messages)) return [];
  return messages.filter((item: unknown): item is ClaudeMessage =>
    isRecord(item) && typeof item.type === 'string' && !item.isStreaming
    && (item.content === undefined || typeof item.content === 'string')
    && (item.raw === undefined || typeof item.raw === 'string' || isRecord(item.raw)))
    .map(({ __turnId, ...message }) => message); // Turn counters restart in each JS realm.
}
