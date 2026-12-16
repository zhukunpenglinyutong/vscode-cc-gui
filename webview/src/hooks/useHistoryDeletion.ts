import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { HistoryData } from '../types';
import { sendBridgeEvent } from '../utils/bridge';

interface Options {
  historyData: HistoryData | null;
  currentSessionId: string | null;
  currentProvider?: string;
  currentView?: string;
  loading: boolean;
  setHistoryData: React.Dispatch<React.SetStateAction<HistoryData | null>>;
  onDeleteCurrent: () => void;
  addToast: (message: string, type: 'success' | 'warning' | 'error') => void;
  t: TFunction;
}

interface Pending {
  provider: string;
  ids: string[];
  listId?: string;
  transition: number;
  timer: ReturnType<typeof setTimeout>;
}

interface Outcome {
  removed: Set<string>;
  failed: string[];
  warning: boolean;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function parseOutcome(message: Record<string, unknown>, request: Pending): Outcome | undefined {
  if (message.provider !== request.provider || message.listId !== request.listId || !Array.isArray(message.results)) return;
  const outstanding = new Set(request.ids);
  const outcome: Outcome = { removed: new Set(), failed: [], warning: Boolean(message.warning) };
  for (const result of message.results) {
    if (!record(result) || typeof result.sessionId !== 'string' || !outstanding.delete(result.sessionId)) return;
    if (result.success === true && result.code === 'deleted') outcome.removed.add(result.sessionId);
    else if (result.success === false && typeof result.code === 'string') outcome.failed.push(result.code);
    else return;
  }
  if (outstanding.size > 0 || message.success !== (outcome.failed.length === 0)) return;
  return outcome;
}

function removeConfirmed(data: HistoryData | null, request: Pending, removed: Set<string>): HistoryData | null {
  if (!data?.sessions || data.listId !== request.listId) return data;
  const sessions = data.sessions.filter(session =>
    session.provider !== request.provider || !removed.has(session.sessionId));
  if (sessions.length === data.sessions.length) return data;
  const favorites = { ...data.favorites };
  for (const id of removed) delete favorites[id];
  return { ...data, sessions, favorites, total: sessions.length };
}

function failureMessage(t: TFunction, code: string): string {
  switch (code) {
    case 'busy': return t('history.deleteBusy');
    case 'readOnly': return t('history.deleteReadOnly');
    case 'failed': return t('history.deleteFailed');
    default: return t('history.deleteRefresh');
  }
}

function confirm(
  options: Options, request: Pending, outcome: Outcome, transition: number,
): void {
  const { currentProvider, currentSessionId, historyData, loading, t, addToast } = options;
  if ((currentProvider && currentProvider !== request.provider) || request.listId !== historyData?.listId) return;
  if (outcome.removed.size) {
    options.setHistoryData(data => removeConfirmed(data, request, outcome.removed));
    if (currentSessionId && outcome.removed.has(currentSessionId) && !loading && transition === request.transition) {
      options.onDeleteCurrent();
    }
  }
  if (outcome.failed.length) {
    addToast(t('history.deleteIncomplete', {
      count: outcome.failed.length, reason: failureMessage(t, outcome.failed[0]),
    }), 'error');
  } else if (outcome.warning) {
    addToast(t('history.deleteCleanupFailed'), 'warning');
  } else {
    addToast(t('history.sessionDeleted'), 'success');
  }
}

function providerFor(data: HistoryData | null, ids: string[]): string | undefined {
  if (!data?.success || !data.sessions || !ids.every(id => id && id.trim() === id)) return;
  const idsToDelete = new Set(ids);
  const selected = data.sessions.filter(session => idsToDelete.has(session.sessionId));
  const provider = selected[0]?.provider;
  if (!provider || selected.length !== ids.length || selected.some(session => session.provider !== provider)) return;
  if (new Set(selected.map(session => session.sessionId)).size !== ids.length) return;
  return provider;
}

export function useHistoryDeletion(options: Options) {
  const pending = useRef(new Map<string, Pending>());
  const latest = useRef(options);
  const transition = useRef(0);
  const [pendingHistoryDeletes, setPending] = useState<ReadonlySet<string>>(new Set());
  const { currentSessionId, currentProvider, currentView, loading } = options;
  useLayoutEffect(() => {
    latest.current = options;
  });
  useLayoutEffect(() => {
    transition.current++;
  }, [currentSessionId, currentProvider, currentView, loading]);

  const publish = useCallback(() => {
    const { currentProvider, historyData } = latest.current;
    const requests = [...pending.current.values()].filter(request =>
      (!currentProvider || request.provider === currentProvider) && request.listId === historyData?.listId);
    setPending(new Set(requests.flatMap(request => request.ids)));
  }, []);
  useLayoutEffect(publish, [publish, currentProvider, options.historyData?.listId]);

  const finish = useCallback((requestId: string) => {
    const request = pending.current.get(requestId);
    if (!request) return;
    clearTimeout(request.timer);
    pending.current.delete(requestId);
    publish();
  }, [publish]);

  useLayoutEffect(() => {
    const requests = pending.current;
    const receive = (json: string) => {
      let message: unknown;
      try {
        message = JSON.parse(json);
      } catch {
        // Uncorrelated input cannot authorize any state change. Timeout triggers a list refresh.
        return;
      }
      if (!record(message) || typeof message.requestId !== 'string') return;
      const request = requests.get(message.requestId);
      if (!request) return;
      const outcome = parseOutcome(message, request);
      if (!outcome) return;
      finish(message.requestId);
      confirm(latest.current, request, outcome, transition.current);
    };
    window.onHistoryDeleteResult = receive;
    return () => {
      if (window.onHistoryDeleteResult === receive) delete window.onHistoryDeleteResult;
      for (const request of requests.values()) clearTimeout(request.timer);
      requests.clear();
    };
  }, [finish]);

  const submit = useCallback((values: string[], batch: boolean) => {
    const { historyData, currentProvider, addToast, t } = latest.current;
    const ids = [...new Set(values)];
    const provider = providerFor(historyData, ids);
    if (!provider || (currentProvider && provider !== currentProvider)) {
      addToast(t('history.deleteRefresh'), 'error');
      return;
    }
    for (const request of pending.current.values()) {
      if (request.provider === provider && request.listId === historyData?.listId
        && ids.some(id => request.ids.includes(id))) return;
    }
    const requestId = crypto.randomUUID();
    const listId = historyData?.listId;
    const timer = setTimeout(() => {
      finish(requestId);
      const current = latest.current;
      if ((current.currentProvider && current.currentProvider !== provider)
        || current.historyData?.listId !== listId) return;
      sendBridgeEvent('load_history_data', provider);
      current.addToast(current.t('history.deleteTimeout'), 'warning');
    }, 15_000);
    pending.current.set(requestId, { ids, provider, listId, transition: transition.current, timer });
    publish();
    const target = batch ? { sessionIds: ids } : { sessionId: ids[0] };
    let sent = false;
    try {
      sent = sendBridgeEvent(batch ? 'delete_sessions' : 'delete_session',
        JSON.stringify({ ...target, provider, listId, requestId }));
    } catch {
      // A disposed host can throw before accepting the message.
    }
    if (!sent) {
      finish(requestId);
      addToast(t('history.deleteFailed'), 'error');
    }
  }, [finish, publish]);

  return {
    pendingHistoryDeletes,
    deleteHistorySession: useCallback((id: string) => submit([id], false), [submit]),
    deleteHistorySessions: useCallback((ids: string[]) => submit(ids, true), [submit]),
  };
}
