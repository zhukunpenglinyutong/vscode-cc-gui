import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogCountdownTimeout } from './useDialogCountdownTimeout';
import { clearDialogDraft, type DialogDraftKind } from '../utils/dialogStateStorage';

export type DialogDecision = void | Promise<boolean>;

interface Options {
  kind: DialogDraftKind;
  id?: string;
  dialogToken?: string;
  isOpen: boolean;
  deadlineMs?: number;
  timeoutSeconds: number;
  onTimeout: (id: string) => DialogDecision;
}

export function useDialogSubmission({ kind, id, dialogToken, isOpen, deadlineMs, timeoutSeconds, onTimeout }: Options) {
  const { t } = useTranslation();
  const [waiting, setWaiting] = useState(false);
  const pending = useRef<Promise<boolean> | null>(null);
  // AppDialogs temporarily covers a pending decision when another modal opens.
  // Its receipt still belongs to this request while isOpen is false.
  useEffect(() => {
    setWaiting(false);
    return () => { pending.current = null; };
  }, [id, dialogToken, deadlineMs]);

  const { remainingSeconds, isTimeWarning, markSubmitted, releaseSubmission } = useDialogCountdownTimeout({
    isOpen, requestKey: dialogToken ?? id, deadlineMs, timeoutSeconds,
    onTimeout: () => {
      // The VS Code host enforces the deadline and sends the matching close.
      if (!id || window.__ccguiRequest) return;
      clearDialogDraft(kind, id, dialogToken);
      onTimeout(id);
    },
  });

  const submit = useCallback((action: () => DialogDecision) => {
    if (!id || pending.current || !markSubmitted()) return;
    const receipt = action();
    if (!receipt) {
      if (!window.__ccguiRequest) clearDialogDraft(kind, id, dialogToken);
      return;
    }
    pending.current = receipt;
    setWaiting(true);
    void receipt.then(accepted => {
      if (pending.current !== receipt || accepted) return;
      pending.current = null;
      releaseSubmission();
      setWaiting(false);
      window.addToast?.(t('chat.sendUnconfirmed'), 'error');
    });
  }, [id, markSubmitted, kind, dialogToken, releaseSubmission, t]);
  return { submit, waiting, remainingSeconds, isTimeWarning };
}
