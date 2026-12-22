import type { QueuedMessage } from '../webview/src/hooks/useMessageQueue';
import type { Attachment } from '../webview/src/components/ChatInputBox/types';

declare global {
  interface Window {
    __ccguiPageState?: { getState(): unknown; setState(state: unknown): void };
    __ccguiBinding?: number;
    __ccguiUltracodeSupported?: boolean;
    __ccguiRequest?: (payload: string) => Promise<boolean>;
    __ccguiRequestResult?: (payload: string) => Promise<{ success: boolean; code?: string }>;
    onDropPathsResolved?: (json: string) => void;
  }
}

export interface QueueEdit {
  id: string;
  queuedAt: number;
  index: number;
}

interface PageDraft {
  showThinking: boolean;
  queue: QueuedMessage[];
  queueEdit: QueueEdit | null;
  handoff: QueuedMessage | null;
  draft: string;
  attachments: Attachment[];
  dialogDrafts: Record<string, unknown>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// The host only echoes this token for a new chat on another CLI in the same workspace.
export function carriesDraft(event: Event): boolean {
  const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
  return isRecord(detail) && detail.generation === window.__ccguiBinding
    && typeof detail.draftToken === 'string' && !!detail.draftToken
    && detail.draftToken === window.__sessionTransitionToken;
}

// A reload has a new JS realm. Only the host-issued panel id and binding
// generation survive. A second panel or a restarted host owns neither.
export function readPageState(root: unknown = window.__ccguiPageState?.getState()): Record<string, unknown> {
  const key = window.__CCGUI_DRAFT_CACHE_KEY__;
  if (!key || !isRecord(root) || !isRecord(root.ccguiChat) || root.ccguiChat.key !== key
    || root.ccguiChat.generation !== window.__ccguiBinding) return {};
  return root.ccguiChat;
}

export function savePageState(patch: Partial<PageDraft>): void {
  const api = window.__ccguiPageState;
  const key = window.__CCGUI_DRAFT_CACHE_KEY__;
  if (!api || !key || !window.__ccguiBinding) return;
  const root = api.getState();
  const ccguiChat = { ...readPageState(root), ...patch, key, generation: window.__ccguiBinding };
  // Clearing an edit must not donate its client ID to unrelated new input.
  if (ccguiChat.queueEdit && !ccguiChat.draft && !ccguiChat.attachments?.length) ccguiChat.queueEdit = null;
  try {
    api.setState({ ...(isRecord(root) ? root : {}), ccguiChat });
  } catch {
    // Keep editing available if VS Code cannot persist the snapshot. Do not log its contents.
    console.warn('[CC GUI] Webview state unavailable');
  }
}

export function readTextDraft(): string {
  const { draft } = readPageState();
  return typeof draft === 'string' ? draft : '';
}

export function isAttachment(value: unknown): value is Attachment {
  return isRecord(value) && typeof value.id === 'string' && typeof value.fileName === 'string'
    && typeof value.mediaType === 'string' && typeof value.data === 'string';
}

export function readAttachments(): Attachment[] {
  const { attachments } = readPageState();
  return Array.isArray(attachments) && attachments.every(isAttachment) ? attachments : [];
}

export function dialogDrafts(): Record<string, unknown> {
  const { dialogDrafts } = readPageState();
  if (!isRecord(dialogDrafts)) return {};
  return Object.fromEntries(Object.entries(dialogDrafts).filter(([, draft]) => isRecord(draft)
    && typeof draft.dialogToken === 'string' && !!draft.dialogToken
    && typeof draft.deadlineMs === 'number' && Number.isFinite(draft.deadlineMs) && draft.deadlineMs > Date.now()));
}
