import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { FileChangeSummary } from '../../types';
import { undoAllFileChanges, undoFileChanges } from '../../utils/bridge';
import type { StatusPanelProps } from './types';

type Options = Pick<StatusPanelProps,
  'currentSessionId' | 'currentProvider' | 'fileChanges' | 'onUndoFile' | 'onDiscardAll'>;

type Request = {
  id: string;
  batch: boolean;
  files: FileChangeSummary[];
  timer: ReturnType<typeof setTimeout>;
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function decode(raw: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    return record(value) ? value : undefined;
  } catch {
    // Without a request id the message cannot settle the pending operation.
    return undefined;
  }
}

function collectResults(request: Request, reply: Record<string, unknown>, current: FileChangeSummary[]) {
  const results: unknown[] = request.batch && Array.isArray(reply.results) ? reply.results : [reply];
  const confirmed: FileChangeSummary[] = [];
  const errors: string[] = [];
  for (const file of request.files) {
    const matches = results.filter(record).filter(result => result.filePath === file.filePath);
    const [result] = matches;
    const active = current.find(item => item.filePath === file.filePath);
    // A later tool call may already have edited the same path. Never dismiss it.
    if (!active || JSON.stringify(active.operations) !== JSON.stringify(file.operations)) continue;
    if (matches.length === 1 && result.success === true && result.status === 'success') {
      confirmed.push(file);
    } else if (typeof result?.error === 'string') {
      errors.push(file.fileName + ' — ' + result.error);
    }
  }
  return { confirmed, errors };
}

export function useUndoRequests({ currentSessionId, currentProvider, fileChanges, onUndoFile, onDiscardAll }: Options) {
  const { t } = useTranslation();
  const pending = useRef<Request | null>(null);
  const [busy, setBusy] = useState<Request | null>(null);

  const reset = useCallback(() => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
    setBusy(null);
  }, []);

  useEffect(() => {
    reset();
    return () => {
      if (pending.current) clearTimeout(pending.current.timer);
      pending.current = null;
    };
  }, [currentSessionId, currentProvider, reset]);

  const fail = useCallback((batch: boolean, message?: string) => {
    const error = message || t('statusPanel.undoUnconfirmed');
    window.addToast?.(t(batch ? 'statusPanel.discardAllFailed' : 'statusPanel.undoFailed', { error }), 'error');
  }, [t]);

  useEffect(() => {
    const settle = (batch: boolean, raw: string) => {
      const request = pending.current;
      const reply = decode(raw);
      if (!request || request.batch !== batch || reply?.requestId !== request.id) return;
      reset();
      const { confirmed, errors } = collectResults(request, reply, fileChanges);
      const complete = confirmed.length === request.files.length && reply.success === true;
      if (complete && batch && onDiscardAll && confirmed.length === fileChanges.length) {
        onDiscardAll();
      } else {
        confirmed.forEach(file => onUndoFile?.(file.filePath));
      }
      if (!complete) {
        fail(batch, errors.join('\n') || (typeof reply.error === 'string' ? reply.error : undefined));
        return;
      }
      const fileName = confirmed[0].fileName;
      window.addToast?.(t(batch ? 'statusPanel.discardAllSuccess' : 'statusPanel.undoSuccess', { fileName }), 'success');
    };
    window.onUndoFileResult = raw => settle(false, raw);
    window.onUndoAllFileResult = raw => settle(true, raw);
    return () => {
      delete window.onUndoFileResult;
      delete window.onUndoAllFileResult;
    };
  }, [fail, fileChanges, onUndoFile, onDiscardAll, reset, t]);

  const requestUndo = useCallback((single?: FileChangeSummary) => {
    if (pending.current || !fileChanges.length) return;
    const batch = !single;
    if (!currentSessionId || (single && !fileChanges.includes(single))) {
      fail(batch);
      return;
    }
    const files = single ? [single] : fileChanges;
    const id = crypto.randomUUID();
    const scope = { requestId: id, provider: currentProvider, sessionId: currentSessionId };
    const timer = setTimeout(() => {
      if (pending.current?.id !== id) return;
      reset();
      fail(batch);
    }, 30_000);
    pending.current = { id, files, batch, timer };
    setBusy(pending.current);
    const payload = files.map(({ filePath, status, operations }) => ({
      filePath, status, operations: operations.map(({ toolUseId, oldString, newString, replaceAll }) => (
        { toolUseId, oldString, newString, replaceAll }
      )),
    }));
    const [item] = payload;
    const sent = batch ? undoAllFileChanges(payload, scope)
      : undoFileChanges(item.filePath, item.status, item.operations, scope);
    if (!sent) {
      reset();
      fail(batch);
    }
  }, [currentProvider, currentSessionId, fail, fileChanges, reset]);

  return {
    requestUndo,
    undoingFile: busy && !busy.batch ? busy.files[0].filePath : null,
    isDiscardingAll: busy?.batch ?? false,
  };
}
