import { useCallback, useContext, useEffect, useRef } from 'react';
import type { Attachment, SubmitChatMessage } from '../types.js';
import type { Dispatch, SetStateAction } from 'react';

import { UIStateContext } from '../../../contexts/UIStateContext';
import { remainingAttachments } from '../../../contexts/pageState';

interface CompletionLike {
  close: () => void;
}

export interface UseSubmitHandlerOptions {
  getTextContent: () => string;
  attachments: Attachment[];
  isLoading: boolean;
  sdkStatusLoading: boolean;
  sdkInstalled: boolean;
  currentProvider: string;
  clearInput: () => void;
  /** Cancel any pending debounced input callbacks to prevent stale values from refilling the input */
  cancelPendingInput: () => void;
  /** Invalidate text content cache to force fresh DOM read on submit */
  invalidateCache: () => void;
  externalAttachments: Attachment[] | undefined;
  setInternalAttachments: Dispatch<SetStateAction<Attachment[]>>;
  /** Clear attachments draft from localStorage */
  clearAttachmentsDraft?: () => void;
  fileCompletion: CompletionLike;
  commandCompletion: CompletionLike;
  agentCompletion: CompletionLike;
  promptCompletion: CompletionLike;
  dollarCommandCompletion: CompletionLike;
  recordInputHistory: (text: string) => void;
  onSubmit?: SubmitChatMessage;
  onInstallSdk?: () => void;
  addToast?: (message: string, type: 'info' | 'warning' | 'error' | 'success') => void;
  t: (key: string, options?: Record<string, unknown>) => string;
}

export function useSubmitHandler({
  getTextContent,
  attachments,
  sdkStatusLoading,
  sdkInstalled,
  currentProvider,
  clearInput,
  cancelPendingInput,
  invalidateCache,
  externalAttachments,
  setInternalAttachments,
  clearAttachmentsDraft,
  fileCompletion,
  commandCompletion,
  agentCompletion,
  promptCompletion,
  dollarCommandCompletion,
  recordInputHistory,
  onSubmit,
  onInstallSdk,
  addToast,
  t,
}: UseSubmitHandlerOptions) {
  const pending = useRef(false);
  const consumeDraftRef = useContext(UIStateContext)?.consumeDraftRef;
  const consumeDraft = useCallback((content: string, submitted: Attachment[]) => {
    invalidateCache();
    if (getTextContent() === content) {
      cancelPendingInput();
      clearInput();
    }
    if (externalAttachments === undefined) {
      const remaining = remainingAttachments(attachments, submitted);
      setInternalAttachments(remaining);
      if (!remaining.length) clearAttachmentsDraft?.();
    }
  }, [invalidateCache, getTextContent, cancelPendingInput, clearInput, externalAttachments,
    attachments, setInternalAttachments, clearAttachmentsDraft]);

  useEffect(() => {
    if (!consumeDraftRef) return;
    const detached = consumeDraftRef.current;
    consumeDraftRef.current = consumeDraft;
    return () => { consumeDraftRef.current = detached; };
  }, [consumeDraftRef, consumeDraft]);

  useEffect(() => () => { pending.current = false; }, []);
  return useCallback(async () => {
    if (pending.current || !onSubmit) return;
    // Force fresh DOM read to avoid stale cache (e.g., after paste)
    invalidateCache();
    const content = getTextContent();
    const cleanContent = content.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();

    if (sdkStatusLoading) {
      addToast?.(t('chat.sdkStatusLoading'), 'info');
      return;
    }

    if (!sdkInstalled) {
      addToast?.(
        t('chat.sdkNotInstalled', {
          provider: currentProvider === 'codex' ? 'Codex' : 'Claude Code',
        }) +
          ' ' +
          t('chat.goInstallSdk'),
        'warning'
      );
      onInstallSdk?.();
      return;
    }

    if (!cleanContent && attachments.length === 0) return;

    // Close completions
    fileCompletion.close();
    commandCompletion.close();
    agentCompletion.close();
    promptCompletion.close();
    dollarCommandCompletion.close();

    pending.current = true;
    try {
      const result = onSubmit(content, attachments.length > 0 ? [...attachments] : undefined);
      const accepted = result instanceof Promise ? await result : result;
      if (accepted === false) return;
      if (!pending.current) {
        if (accepted === true) consumeDraftRef?.current(content, attachments);
        return;
      }
    } catch {
      addToast?.(t('chat.bridgeUnavailable'), 'error');
      return;
    } finally {
      pending.current = false;
    }
    recordInputHistory(content);
    (consumeDraftRef?.current ?? consumeDraft)(content, attachments);
  }, [
    getTextContent,
    invalidateCache,
    attachments,
    sdkStatusLoading,
    sdkInstalled,
    currentProvider,
    consumeDraftRef,
    consumeDraft,
    fileCompletion,
    commandCompletion,
    agentCompletion,
    promptCompletion,
    dollarCommandCompletion,
    recordInputHistory,
    onSubmit,
    onInstallSdk,
    addToast,
    t,
  ]);
}
