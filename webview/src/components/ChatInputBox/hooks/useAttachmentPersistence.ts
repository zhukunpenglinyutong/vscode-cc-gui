import { useCallback, useEffect, useRef } from 'react';
import type { Attachment } from '../types.js';
import { isAttachment, readPageState, savePageState } from '../../../contexts/pageState';

/** localStorage key for chat input attachments draft */
export const ATTACHMENTS_DRAFT_KEY = 'chat-input-attachments-draft';

/** Maximum size for serialized attachments draft (2MB) */
const MAX_DRAFT_SIZE = 2097152; // 2 * 1024 * 1024

function saveAttachmentsDraft(attachments: Attachment[]): void {
  if (window.__CCGUI_DRAFT_CACHE_KEY__) {
    savePageState({ attachments });
    return;
  }
  try {
    const serialized = JSON.stringify(attachments);
    if (!attachments.length || serialized.length > MAX_DRAFT_SIZE) {
      localStorage.removeItem(ATTACHMENTS_DRAFT_KEY);
    } else {
      localStorage.setItem(ATTACHMENTS_DRAFT_KEY, serialized);
    }
  } catch {
    console.warn('[Chat] Attachment draft unavailable');
  }
}

function loadAttachmentsDraft(): Attachment[] {
  try {
    const value: unknown = window.__CCGUI_DRAFT_CACHE_KEY__
      ? readPageState().attachments
      : JSON.parse(localStorage.getItem(ATTACHMENTS_DRAFT_KEY) ?? '[]');
    return Array.isArray(value) && value.every(isAttachment) ? value : [];
  } catch {
    // Corrupt drafts are never sent or merged with the current page.
    return [];
  }
}

export interface UseAttachmentPersistenceOptions {
  /**
   * Current attachments state
   */
  attachments: Attachment[];
  /**
   * Whether the component is in controlled mode (external attachments)
   * If true, persistence is disabled (parent manages state)
   */
  isControlled: boolean;
  /**
   * Callback to restore attachments from page storage on mount
   */
  onRestore: (attachments: Attachment[]) => void;
}

export interface UseAttachmentPersistenceReturn {
  /**
   * Save current attachments to page storage
   */
  saveDraft: () => void;
  /**
   * Clear attachments draft from page storage
   */
  clearDraft: () => void;
}

// VS Code keeps the attachment draft in its own Webview state. The legacy
// transport retains its previous localStorage limit.
export function useAttachmentPersistence({
  attachments,
  isControlled,
  onRestore,
}: UseAttachmentPersistenceOptions): UseAttachmentPersistenceReturn {
  const isFirstMountRef = useRef(true);
  const prevAttachmentsRef = useRef<Attachment[]>([]);

  // Restore draft on mount (uncontrolled mode only)
  useEffect(() => {
    if (!isFirstMountRef.current) return;
    if (isControlled) return;

    isFirstMountRef.current = false;

    const draft = loadAttachmentsDraft();
    if (draft.length > 0) {
      onRestore(draft);
    }
  }, [isControlled, onRestore]);

  // Auto-save on attachments change (uncontrolled mode only)
  useEffect(() => {
    if (isControlled) return;

    // Skip saving if attachments haven't actually changed (avoid infinite loops)
    const prevAttachments = prevAttachmentsRef.current;
    const hasChanged =
      attachments.length !== prevAttachments.length ||
      attachments.some((att, i) => att.id !== prevAttachments[i]?.id);

    if (!hasChanged) return;

    prevAttachmentsRef.current = attachments;
    saveAttachmentsDraft(attachments);
  }, [attachments, isControlled]);

  // Manual save (for controlled mode or explicit saves)
  const saveDraft = useCallback(() => {
    saveAttachmentsDraft(attachments);
  }, [attachments]);

  // Clear draft (stable reference - no dependencies)
  const clearDraft = useCallback(() => {
    saveAttachmentsDraft([]);
  }, []);

  return { saveDraft, clearDraft };
}
