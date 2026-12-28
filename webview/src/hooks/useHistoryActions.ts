import { listEvidence, regenerateTitle } from '../../../vscode-webview/historyAnnotations';
import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { HistoryData } from '../types';
import { sendBridgeEvent } from '../utils/bridge';
import type { UseSessionManagementOptions } from './sessionManagementTypes';

// Backend title regeneration times out after 90s; this fallback clears the
// spinner state a bit later so the UI never gets stuck without a result.
const TITLE_REGENERATION_TIMEOUT_MS = 100000;

function withoutTitleRequest(previous: Set<string>, sessionId: string) {
  if (!previous.has(sessionId)) return previous;
  const next = new Set(previous);
  next.delete(sessionId);
  return next;
}

type TitleOptions = Pick<UseSessionManagementOptions, 'setRegeneratingTitleSessionIds' | 'addToast' | 't'>;

function useTitleRegeneration(
  { setRegeneratingTitleSessionIds, addToast, t, currentSessionId }: HistoryOptions,
  historyDataRef: RefObject<HistoryData | null>,
  pendingTitles: RefObject<Set<string>>,
) {
  // Request AI regeneration of a session title from its conversation content.
  // The backend relays the outcome via window.onTitleRegenerated (registered
  // once in sessionCallbacks), which applies the new title, clears the shared
  // spinner state, and shows the result toast.
  // Safety net: if the backend never answers (daemon lost, callback dropped),
  // the fallback timer removes the spinner so it cannot spin forever. The
  // backend timeout (90s) plus relay margin fits comfortably below it.
  const titleRegenerationTimeoutsRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  useEffect(() => {
    const timers = titleRegenerationTimeoutsRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  // Clears the in-flight bookkeeping (timeout map + spinner set) when the
  // result callback arrives. The fallback timer calls the same cleanup, so
  // both completion paths keep the map and set in agreement.
  const settleTitleRegeneration = useCallback((sessionId: string) => {
    const timer = titleRegenerationTimeoutsRef.current.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      titleRegenerationTimeoutsRef.current.delete(sessionId);
    }
    setRegeneratingTitleSessionIds(prev => withoutTitleRequest(prev, sessionId));
  }, [setRegeneratingTitleSessionIds]);

  const regenerateHistoryTitle = useCallback((sessionId: string) => {
    // The timeout map is the source of truth for in-flight regenerations: an
    // entry exists until the result callback (or the fallback timer) removes
    // it, so a second trigger while one is running is a no-op.
    if (titleRegenerationTimeoutsRef.current.has(sessionId)) return;

    setRegeneratingTitleSessionIds(prev => new Set(prev).add(sessionId));
    const timer = setTimeout(() => {
      titleRegenerationTimeoutsRef.current.delete(sessionId);
      setRegeneratingTitleSessionIds(prev => withoutTitleRequest(prev, sessionId));
      addToast(t('history.titleRegenerateFailed.generic'), 'error');
    }, TITLE_REGENERATION_TIMEOUT_MS);
    titleRegenerationTimeoutsRef.current.set(sessionId, timer);

    if (window.__ccguiPageState) {
      const generation = window.__ccguiBinding;
      const listId = sessionId === currentSessionId ? undefined : listEvidence(historyDataRef.current, sessionId);
      void regenerateTitle(sessionId, listId).then(title => {
        if (titleRegenerationTimeoutsRef.current.get(sessionId) !== timer) return;
        const current = historyDataRef.current;
        if (generation !== window.__ccguiBinding || pendingTitles.current.has(sessionId)
          || current?.sessions?.some(s => s.sessionId === sessionId && s.hasCustomTitle)
          || (listId && listEvidence(current, sessionId) !== listId)) return settleTitleRegeneration(sessionId);
        window.onTitleRegenerated?.(JSON.stringify({ sessionId, success: !!title, title }));
      });
    } else {
      sendBridgeEvent('regenerate_session_title', JSON.stringify({ sessionId }));
    }
  }, [setRegeneratingTitleSessionIds, settleTitleRegeneration, currentSessionId, addToast, t, historyDataRef, pendingTitles]);

  return { regenerateHistoryTitle, settleTitleRegeneration };
}

type HistoryOptions = TitleOptions & Pick<UseSessionManagementOptions,
  'historyData' | 'currentSessionId' | 'currentProvider' | 'setHistoryData' | 'setCustomSessionTitle'
>;

function useHistoryTitles(options: HistoryOptions, historyDataRef: RefObject<HistoryData | null>) {
  const { historyData, currentProvider, currentSessionId, setHistoryData, setCustomSessionTitle, addToast, t } = options;
  const pendingTitles = useRef(new Set<string>());
  const { regenerateHistoryTitle, settleTitleRegeneration } = useTitleRegeneration(options, historyDataRef, pendingTitles);

  const updateHistoryTitle = useCallback(async (sessionId: string, newTitle: string) => {
    if (window.__ccguiPageState) {
      const generation = window.__ccguiBinding;
      const listId = sessionId === currentSessionId ? undefined : listEvidence(historyData, sessionId);
      const payload = JSON.stringify({ sessionId, title: newTitle, provider: currentProvider || 'claude', listId });
      if (pendingTitles.current.has(sessionId)) return;
      pendingTitles.current.add(sessionId);
      const accepted = await window.__ccguiRequest?.('update_title:' + payload).catch(() => false);
      pendingTitles.current.delete(sessionId);
      if (generation !== window.__ccguiBinding || (listId && listEvidence(historyDataRef.current, sessionId) !== listId)) return;
      if (!accepted) {
        addToast(t('chat.bridgeUnavailable'), 'error');
        return;
      }
    } else {
      sendBridgeEvent('update_title', JSON.stringify({ sessionId, customTitle: newTitle }));
    }

    // The chat header derives its title from customSessionTitle, which only the
    // header editor used to update. Retitle the session on screen when the edit
    // comes from the history list.
    if (sessionId === currentSessionId) {
      setCustomSessionTitle(newTitle);
    }

    // Immediately update frontend state. Marking hasCustomTitle here hides the
    // refresh-title buttons right away (a manual title now wins over any AI
    // title), matching what HistoryLoadService reports after the next reload.
    if (historyData && historyData.sessions) {
      setHistoryData(previous => previous?.sessions ? {
        ...previous,
        sessions: previous.sessions.map(session => session.sessionId === sessionId
          ? { ...session, title: newTitle, hasCustomTitle: true }
          : session),
      } : previous);

      // Show success toast
      addToast(t('history.titleUpdated'), 'success');
    }
  }, [historyData, historyDataRef, setHistoryData, addToast, t, currentProvider, currentSessionId, setCustomSessionTitle]);

  // AI-generated titles are already persisted by saveAiTitle to the JSONL
  // session file. This skips the round-trip through the customTitle endpoint,
  // which would otherwise reject titles over its length limit.
  const applyHistoryTitleLocal = useCallback((sessionId: string, newTitle: string) => {
    setHistoryData(previous => previous?.sessions ? {
      ...previous,
      sessions: previous.sessions.map(session => session.sessionId === sessionId ? { ...session, title: newTitle } : session),
    } : previous);
  }, [setHistoryData]);

  return { updateHistoryTitle, applyHistoryTitleLocal, regenerateHistoryTitle, settleTitleRegeneration };
}

export function useHistoryActions(options: HistoryOptions, historyDataRef: RefObject<HistoryData | null>) {
  const { historyData, currentProvider, setHistoryData, addToast, t } = options;
  const titles = useHistoryTitles(options, historyDataRef);

  // Export history session
  const exportHistorySession = useCallback((sessionId: string, title: string) => {
    const session = historyDataRef.current?.sessions?.find(s => s.sessionId === sessionId);
    const exportData = JSON.stringify({
      sessionId,
      title,
      provider: session?.provider || currentProvider || 'claude',
    });
    if (window.__ccguiRequest) void window.__ccguiRequest('export_session:' + exportData);
    else sendBridgeEvent('export_session', exportData);
  }, [currentProvider, historyDataRef]);

  const pendingFavorites = useRef(new Set<string>());
  const toggleFavoriteSession = useCallback(async (sessionId: string) => {
    if (window.__ccguiPageState) {
      const generation = window.__ccguiBinding;
      const row = historyData?.sessions?.find(s => s.sessionId === sessionId);
      const listId = listEvidence(historyData, sessionId);
      if (!row || !listId || pendingFavorites.current.has(sessionId)) return;
      const payload = JSON.stringify({ sessionId, provider: currentProvider, listId, expectedFavorite: !!row.isFavorited });
      pendingFavorites.current.add(sessionId);
      const accepted = await window.__ccguiRequest?.('toggle_favorite:' + payload).catch(() => false);
      pendingFavorites.current.delete(sessionId);
      if (generation !== window.__ccguiBinding || listEvidence(historyDataRef.current, sessionId) !== listId) return;
      if (!accepted) return addToast(t('chat.bridgeUnavailable'), 'error');
    } else {
      sendBridgeEvent('toggle_favorite', sessionId);
    }

    // Immediately update frontend state
    if (historyData && historyData.sessions) {
      // Counts may arrive before React commits another render, so edit the latest rows.
      setHistoryData(previous => {
        if (!previous?.sessions) return previous;
        const sessions = previous.sessions.map(session => {
          if (session.sessionId !== sessionId) return session;
          const isFavorited = !session.isFavorited;
          return { ...session, isFavorited, favoritedAt: isFavorited ? Date.now() : undefined };
        });
        return { ...previous, sessions };
      });

      // Show toast
      const session = historyData.sessions.find(s => s.sessionId === sessionId);
      if (session?.isFavorited) {
        addToast(t('history.unfavorited'), 'success');
      } else {
        addToast(t('history.favorited'), 'success');
      }
    }
  }, [historyData, historyDataRef, setHistoryData, addToast, t, currentProvider]);

  // Convert SDK-created session to CLI-recognizable session.
  // The backend sends an onConversionResult callback with success/failure;
  // the registered handler in sessionCallbacks shows the appropriate toast
  // and triggers a deep-search reload on failure to restore the correct state.
  // We optimistically change the entrypoint from 'sdk-cli' to 'cli' so the badge disappears
  // immediately.  Functional update avoids depending on historyData directly,
  // keeping the callback reference stable across renders.
  const convertToCliSession = useCallback((sessionId: string) => {
    sendBridgeEvent('convert_to_cli_session', sessionId);

    // Optimistically change entrypoint while the backend works.
    setHistoryData(prev => {
      if (!prev?.sessions) return prev;
      return {
        ...prev,
        sessions: prev.sessions.map(s =>
          s.sessionId === sessionId ? { ...s, entrypoint: 'cli' } : s
        ),
      };
    });
  }, [setHistoryData]);

  return {
    exportHistorySession,
    toggleFavoriteSession,
    ...titles,
    convertToCliSession,
  };
}
