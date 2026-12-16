import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { ClaudeMessage, HistoryData } from '../types';
import { useHistoryDeletion } from './useHistoryDeletion';
import { releaseSessionTransition, startSessionTransition } from './windowCallbacks/sessionTransition';
import { requestChatEvent, sendBridgeEvent } from '../utils/bridge';
import { getSkipNewSessionConfirm } from '../utils/skipNewSessionConfirm';
import { clearAllPersistedExpanded } from '../utils/expandedState';

type ViewMode = 'chat' | 'history' | 'settings';

type ToastType = 'info' | 'success' | 'warning' | 'error';

const createSessionTransitionToken = () =>
  `transition-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;

interface UseSessionManagementOptions {
  messages: ClaudeMessage[];
  loading: boolean;
  historyData: HistoryData | null;
  currentSessionId: string | null;
  customSessionTitle?: string | null;
  /** Active runtime provider (claude/codex/grok/…); used when snapshotting live sessions. */
  currentProvider?: string;
  currentView?: ViewMode;
  setHistoryData: React.Dispatch<React.SetStateAction<HistoryData | null>>;
  setMessages: React.Dispatch<React.SetStateAction<ClaudeMessage[]>>;
  setCurrentView: (view: ViewMode) => void;
  setCurrentSessionId: (id: string | null) => void;
  setCustomSessionTitle: (title: string | null) => void;
  setUsagePercentage: (percent: number) => void;
  setUsageUsedTokens: (tokens: number | undefined) => void;
  setUsageMaxTokens: (tokens: number | undefined) => void;
  setStatus: (status: string) => void;
  setLoading: (loading: boolean) => void;
  setIsThinking: (thinking: boolean) => void;
  setStreamingActive: (active: boolean) => void;
  clearToasts: () => void;
  addToast: (message: string, type?: ToastType) => void;
  t: TFunction;

  /**
   * Discards messages still waiting in the send queue. Queued messages belong
   * to the session they were typed in, so they must not leak into the next
   * session when the user switches away.
   */
  clearQueuedMessages?: () => void;
  onTransitionAccepted?: (provider?: string, workspaceChanged?: boolean) => void;
}

interface UseSessionManagementReturn {
  showNewSessionConfirm: boolean;
  showInterruptConfirm: boolean;
  suppressNextStatusToastRef: React.MutableRefObject<boolean>;
  createNewSession: () => void;
  forceCreateNewSession: () => boolean | Promise<boolean>;
  forceCreateNewSessionWithProvider: (providerId: string) => void;
  handleConfirmNewSession: () => void;
  handleCancelNewSession: () => void;
  handleConfirmInterrupt: () => void;
  handleCancelInterrupt: () => void;
  loadHistorySession: (sessionId: string, provider?: string) => void;
  /** True while a live/previous session snapshot exists to return to (see returnToLiveSession). */
  hasReturnableSession: boolean;
  /** Restores the session that was active before the user opened a history item. */
  returnToLiveSession: () => void;
  pendingHistoryDeletes: ReadonlySet<string>;
  deleteHistorySession: (sessionId: string) => void;
  deleteHistorySessions: (sessionIds: string[]) => void;
  exportHistorySession: (sessionId: string, title: string) => void;
  toggleFavoriteSession: (sessionId: string) => void;
  updateHistoryTitle: (sessionId: string, newTitle: string, source?: 'history') => void;
  applyHistoryTitleLocal: (sessionId: string, newTitle: string) => void;
  convertToCliSession: (sessionId: string) => void;
}

/**
 * Hook for managing session operations (create, load, delete, export, etc.)
 */
export function useSessionManagement({
  messages,
  loading,
  historyData,
  currentSessionId,
  customSessionTitle = null,
  currentProvider,
  currentView,
  setHistoryData,
  setMessages,
  setCurrentView,
  setCurrentSessionId,
  setCustomSessionTitle,
  setUsagePercentage,
  setUsageUsedTokens,
  setUsageMaxTokens,
  setStatus,
  setLoading: setLoadingState,
  setIsThinking,
  setStreamingActive,
  clearToasts,
  addToast,
  t,
  clearQueuedMessages,
  onTransitionAccepted,
}: UseSessionManagementOptions): UseSessionManagementReturn {
  const [showNewSessionConfirm, setShowNewSessionConfirm] = useState(false);
  const [showInterruptConfirm, setShowInterruptConfirm] = useState(false);
  const pendingTransition = useRef<string | null>(null);
  const suppressNextStatusToastRef = useRef(false);
  useEffect(() => () => {
    pendingTransition.current = null;
    releaseSessionTransition();
  }, []);
  const historyDataRef = useRef(historyData);
  historyDataRef.current = historyData;
  const currentProviderRef = useRef(currentProvider);
  currentProviderRef.current = currentProvider;

  // Snapshot of the session that was on screen before the user opened a history
  // item, so we can restore it exactly (rather than leaving the historical
  // session's data permanently in place with no way back). Only captured once
  // per "history detour" — browsing several history items in a row keeps
  // pointing back at the original live session, not the last-viewed history item.
  // `provider` is required so returnToLiveSession reloads via the correct history
  // backend (Grok vs Claude vs Codex) even if historyData was replaced later.
  const liveSessionSnapshotRef = useRef<{
    sessionId: string | null;
    title: string | null;
    messages: ClaudeMessage[];
    provider?: string;
  } | null>(null);
  const [hasReturnableSession, setHasReturnableSession] = useState(false);
  const clearLiveSessionSnapshot = useCallback(() => {
    liveSessionSnapshotRef.current = null;
    setHasReturnableSession(false);
  }, []);
  const beginSessionTransition = useCallback((nextSessionId: string | null, nextTitle: string | null, token: string) => {
    startSessionTransition(token);
    // Clear expand/collapse cache on session switch to avoid unbounded growth
    clearAllPersistedExpanded();
    // Use the single cleanup entry point exposed by useWindowCallbacks.
    // This clears both React state AND internal streaming refs in one shot,
    // and cancels any deferred updateMessages that would re-apply the old chat.
    if (typeof window.__resetTransientUiState === 'function') {
      window.__resetTransientUiState();
    } else {
      // Fallback if useWindowCallbacks hasn't mounted yet (e.g. during SSR/tests)
      if (typeof window.__cancelPendingUpdateMessages === 'function') {
        window.__cancelPendingUpdateMessages();
      }
      clearToasts();
      setStatus('');
      setLoadingState(false);
      setIsThinking(false);
      setStreamingActive(false);
      clearQueuedMessages?.();
    }
    // Always clear messages after reset so a concurrent deferred updater that
    // slipped through still loses to this last write in the same tick.
    setMessages([]);
    setCurrentSessionId(nextSessionId);
    setCustomSessionTitle(nextTitle);
    setUsagePercentage(0);
    setUsageUsedTokens(undefined);
    setUsageMaxTokens(undefined);
  }, [clearToasts, setStatus, setLoadingState, setIsThinking, setStreamingActive, setMessages, setCurrentSessionId, setCustomSessionTitle, setUsagePercentage, setUsageUsedTokens, setUsageMaxTokens, clearQueuedMessages]);

  useEffect(() => {
    const resetWorkspace = () => {
      // The host has already replaced this binding. A preceding history/new
      // request can no longer commit, and no session_id reply is needed.
      pendingTransition.current = null;
      beginSessionTransition(null, null, createSessionTransitionToken());
      clearLiveSessionSnapshot();
      setShowNewSessionConfirm(false);
      setShowInterruptConfirm(false);
      setHistoryData(null);
      if (currentView === 'history') setCurrentView('chat');
      onTransitionAccepted?.(undefined, true);
      releaseSessionTransition();
    };
    window.addEventListener('ccgui-workspace-changed', resetWorkspace);
    return () => window.removeEventListener('ccgui-workspace-changed', resetWorkspace);
  }, [beginSessionTransition, clearLiveSessionSnapshot, currentView, setHistoryData, setCurrentView, onTransitionAccepted]);

  const transition = useCallback((
    sessionId: string | null, title: string | null, provider?: string, afterCommit?: () => void,
  ) => {
    if (pendingTransition.current) return false;
    const transitionToken = createSessionTransitionToken();
    pendingTransition.current = transitionToken;
    const event = sessionId ? 'load_session' : 'create_new_session';
    const finish = (accepted: boolean) => {
      if (pendingTransition.current !== transitionToken) return false;
      pendingTransition.current = null;
      if (!accepted) {
        addToast(t('chat.transitionFailed', { defaultValue: 'Could not switch sessions. Refresh and retry.' }), 'error');
        return false;
      }
      beginSessionTransition(sessionId, title, transitionToken);
      onTransitionAccepted?.(provider);
      afterCommit?.();
      return true;
    };
    if (window.__ccguiRequest) {
      // The host validates the whole target before retiring the old turn. While
      // pending, its messages and approval callbacks must still be accepted.
      return requestChatEvent(event, {
        transitionToken, provider: provider ?? currentProviderRef.current,
        ...(sessionId && { sessionId }),
      }).then(finish);
    }
    // Older hosts only expose individual string commands.
    if (loading && !sendBridgeEvent('interrupt_session')) return finish(false);
    if (provider && !sendBridgeEvent('set_provider', provider)) return finish(false);
    return finish(sendBridgeEvent(event, sessionId ? JSON.stringify({ sessionId, provider }) : ''));
  }, [loading, beginSessionTransition, onTransitionAccepted, addToast, t]);

  const forceCreateNewSession = useCallback(
    () => transition(null, null, undefined, clearLiveSessionSnapshot), [transition, clearLiveSessionSnapshot],
  );
  const forceCreateNewSessionWithProvider = useCallback(
    (providerId: string) => transition(null, null, providerId, clearLiveSessionSnapshot), [transition, clearLiveSessionSnapshot],
  );
  const createNewSession = useCallback(() => {
    if (loading) setShowInterruptConfirm(true);
    else if (messages.length && !getSkipNewSessionConfirm()) setShowNewSessionConfirm(true);
    else void forceCreateNewSession();
  }, [messages.length, loading, forceCreateNewSession]);

  const handleConfirmNewSession = useCallback(() => {
    setShowNewSessionConfirm(false);
    void forceCreateNewSession();
  }, [forceCreateNewSession]);
  const handleCancelNewSession = useCallback(() => setShowNewSessionConfirm(false), []);
  const handleConfirmInterrupt = useCallback(() => {
    setShowInterruptConfirm(false);
    void forceCreateNewSession();
  }, [forceCreateNewSession]);
  const handleCancelInterrupt = useCallback(() => setShowInterruptConfirm(false), []);

  const loadHistorySession = useCallback((sessionId: string, provider?: string) => {
    const data = historyDataRef.current;
    const resolvedProvider = provider || data?.sessions?.find(s => s.sessionId === sessionId)?.provider
      || data?.provider || currentProviderRef.current;
    const session = data?.sessions?.find(s => s.sessionId === sessionId
      && (s.provider || data.provider) === resolvedProvider);
    if (!sessionId.trim() || !resolvedProvider) {
      addToast(t('history.loadFailed'), 'error');
      return;
    }
    void transition(sessionId, session?.title ?? null, resolvedProvider, () => {
      if (!liveSessionSnapshotRef.current) {
        liveSessionSnapshotRef.current = {
          sessionId: currentSessionId, title: customSessionTitle, messages,
          provider: currentProvider || data?.sessions?.find(s => s.sessionId === currentSessionId)?.provider,
        };
        setHasReturnableSession(true);
      }
      setCurrentView('chat');
    });
  }, [transition, currentSessionId, customSessionTitle, currentProvider, messages, setCurrentView, addToast, t]);

  const returnToLiveSession = useCallback(() => {
    const snapshot = liveSessionSnapshotRef.current;
    if (!snapshot) return;
    void transition(snapshot.sessionId, snapshot.title, snapshot.provider, () => {
      clearLiveSessionSnapshot();
      if (!snapshot.sessionId) setMessages(snapshot.messages);
      setCurrentView('chat');
    });
  }, [transition, clearLiveSessionSnapshot, setCurrentView, setMessages]);

  const historyDeletion = useHistoryDeletion({
    historyData, currentSessionId, currentView, currentProvider, loading, setHistoryData, addToast, t,
    onDeleteCurrent() {
      void transition(null, null, undefined, () => {
        clearLiveSessionSnapshot();
        suppressNextStatusToastRef.current = true;
      });
    },
  });

  // Export history session
  const exportHistorySession = useCallback((sessionId: string, title: string) => {
    const exportData = JSON.stringify({ sessionId, title });
    sendBridgeEvent('export_session', exportData);
  }, []);

  // Toggle favorite status
  const toggleFavoriteSession = useCallback((sessionId: string) => {
    // Send favorite toggle request to backend
    sendBridgeEvent('toggle_favorite', sessionId);

    // Immediately update frontend state
    if (historyData && historyData.sessions) {
      const updatedSessions = historyData.sessions.map(session => {
        if (session.sessionId === sessionId) {
          const isFavorited = !session.isFavorited;
          return {
            ...session,
            isFavorited,
            favoritedAt: isFavorited ? Date.now() : undefined
          };
        }
        return session;
      });

      setHistoryData({
        ...historyData,
        sessions: updatedSessions
      });

      // Show toast
      const session = historyData.sessions.find(s => s.sessionId === sessionId);
      if (session?.isFavorited) {
        addToast(t('history.unfavorited'), 'success');
      } else {
        addToast(t('history.favorited'), 'success');
      }
    }
  }, [historyData, setHistoryData, addToast, t]);

  const updateHistoryTitle = useCallback((sessionId: string, newTitle: string, source?: 'history') => {
    const data = historyDataRef.current;
    const row = data?.sessions?.find(session => session.sessionId === sessionId);
    // A chat can acquire its real SDK ID while a different provider's list is open.
    const provider = source === 'history' ? row?.provider ?? data?.provider : currentProviderRef.current;
    const listId = source === 'history' ? data?.listId : undefined;
    sendBridgeEvent('update_title', JSON.stringify({ sessionId, customTitle: newTitle, provider, listId }));

    if (data?.sessions && row && (row.provider ?? data.provider) === provider) {
      const sessions = data.sessions.map(session => session === row ? { ...session, title: newTitle } : session);
      setHistoryData({ ...data, sessions });
      addToast(t('history.titleUpdated'), 'success');
    }
  }, [setHistoryData, addToast, t]);

  // AI-generated titles are already persisted by saveAiTitle to the JSONL
  // session file. This skips the round-trip through the customTitle endpoint,
  // which would otherwise reject titles over its length limit.
  const applyHistoryTitleLocal = useCallback((sessionId: string, newTitle: string) => {
    if (historyData && historyData.sessions) {
      const updatedSessions = historyData.sessions.map(session =>
        session.sessionId === sessionId && (session.provider ?? historyData.provider) === currentProviderRef.current
          ? { ...session, title: newTitle } : session
      );
      setHistoryData({
        ...historyData,
        sessions: updatedSessions
      });
    }
  }, [historyData, setHistoryData]);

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
    showNewSessionConfirm,
    showInterruptConfirm,
    suppressNextStatusToastRef,
    createNewSession,
    forceCreateNewSession,
    forceCreateNewSessionWithProvider,
    handleConfirmNewSession,
    handleCancelNewSession,
    handleConfirmInterrupt,
    handleCancelInterrupt,
    loadHistorySession,
    hasReturnableSession,
    returnToLiveSession,
    ...historyDeletion,
    exportHistorySession,
    toggleFavoriteSession,
    updateHistoryTitle,
    applyHistoryTitleLocal,
    convertToCliSession,
  };
}
