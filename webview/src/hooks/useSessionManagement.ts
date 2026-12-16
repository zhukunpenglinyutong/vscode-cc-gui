import { useCallback, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { ClaudeMessage, HistoryData } from '../types';
import { useHistoryDeletion } from './useHistoryDeletion';
import { sendBridgeEvent } from '../utils/bridge';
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
}

interface UseSessionManagementReturn {
  showNewSessionConfirm: boolean;
  showInterruptConfirm: boolean;
  suppressNextStatusToastRef: React.MutableRefObject<boolean>;
  createNewSession: () => void;
  forceCreateNewSession: () => void;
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
}: UseSessionManagementOptions): UseSessionManagementReturn {
  const [showNewSessionConfirm, setShowNewSessionConfirm] = useState(false);
  const [showInterruptConfirm, setShowInterruptConfirm] = useState(false);
  const pendingActionRef = useRef<'newSession' | null>(null);
  const suppressNextStatusToastRef = useRef(false);
  const transitionTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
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
  const beginSessionTransition = useCallback((nextSessionId: string | null, nextTitle: string | null) => {
    window.__sessionTransitioning = true;
    window.__sessionTransitionToken = createSessionTransitionToken();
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
    }
    // Always clear messages after reset so a concurrent deferred updater that
    // slipped through still loses to this last write in the same tick.
    setMessages([]);
    // Queued messages were typed against the outgoing session — dropping them
    // here keeps them from firing into the freshly opened one. The reset via
    // window.__resetTransientUiState above already clears the queue too (it
    // also covers the host-driven clearMessages path); this explicit call only
    // guards the fallback branch where that global isn't registered yet.
    // A plain interrupt (no transition) intentionally keeps the queue so the
    // pending messages still get sent once the turn ends.
    if (clearQueuedMessages) {
      clearQueuedMessages();
    }
    setCurrentSessionId(nextSessionId);
    setCustomSessionTitle(nextTitle);
    setUsagePercentage(0);
    setUsageUsedTokens(undefined);
    setUsageMaxTokens(undefined);

    // FIX: Safety timeout to auto-release the session transition guard.
    // If the backend's historyLoadComplete signal is lost (e.g., JCEF IPC failure
    // during webview reload, or a backend error that prevents the callback),
    // __sessionTransitioning would remain true permanently, silently dropping ALL
    // message callbacks (updateMessages, onContentDelta, onStreamStart, etc.).
    // This makes the webview appear "dead" while the backend continues working.
    if (transitionTimeoutRef.current !== null) {
      clearTimeout(transitionTimeoutRef.current);
    }
    const token = window.__sessionTransitionToken;
    transitionTimeoutRef.current = setTimeout(() => {
      transitionTimeoutRef.current = null;
      if (window.__sessionTransitioning && window.__sessionTransitionToken === token) {
        console.warn('[SessionManagement] Transition guard timed out — auto-releasing');
        window.__sessionTransitioning = false;
        window.__sessionTransitionToken = null;
      }
    }, 15_000); // 15 seconds — generous enough for slow history loads
  }, [clearToasts, setStatus, setLoadingState, setIsThinking, setStreamingActive, setMessages, setCurrentSessionId, setCustomSessionTitle, setUsagePercentage, setUsageUsedTokens, setUsageMaxTokens, clearQueuedMessages]);

  // Create new session
  const createNewSession = useCallback(() => {
    // [FIX] Prioritize loading check - if AI is responding, must interrupt first
    // This prevents creating new session without stopping the current conversation
    if (loading) {
      // If loading (AI is responding), show interrupt confirmation.
      // NOTE: The "don't ask again" preference deliberately does NOT apply here —
      // interrupting an in-progress AI response is a more dangerous operation
      // and must always require explicit confirmation.
      pendingActionRef.current = 'newSession';
      setShowInterruptConfirm(true);
    } else if (messages.length > 0) {
      // If the user previously ticked "don't ask again", skip the dialog and
      // proceed directly. Preference is read fresh each call so the setting
      // page toggle takes effect immediately.
      if (getSkipNewSessionConfirm()) {
        clearLiveSessionSnapshot();
        beginSessionTransition(null, null);
        sendBridgeEvent('create_new_session');
        return;
      }
      // If there are messages but not loading, show new session confirmation
      pendingActionRef.current = 'newSession';
      setShowNewSessionConfirm(true);
    } else {
      // If empty and not loading, directly create new session
      clearLiveSessionSnapshot();
      beginSessionTransition(null, null);
      sendBridgeEvent('create_new_session');
    }
  }, [beginSessionTransition, clearLiveSessionSnapshot, messages.length, loading]);

  // Force create new session (no confirmation, used by /clear /new /reset commands)
  const forceCreateNewSession = useCallback(() => {
    if (loading) {
      sendBridgeEvent('interrupt_session');
    }
    clearLiveSessionSnapshot();
    beginSessionTransition(null, null);
    sendBridgeEvent('create_new_session');
  }, [beginSessionTransition, clearLiveSessionSnapshot, loading]);

  const forceCreateNewSessionWithProvider = useCallback((providerId: string) => {
    if (loading) {
      sendBridgeEvent('interrupt_session');
    }
    clearLiveSessionSnapshot();
    beginSessionTransition(null, null);
    sendBridgeEvent('set_provider', providerId);
    sendBridgeEvent('create_new_session');
  }, [beginSessionTransition, clearLiveSessionSnapshot, loading]);

  // Confirm new session
  const handleConfirmNewSession = useCallback(() => {
    setShowNewSessionConfirm(false);
    // [FIX] Safety check: if loading started while dialog was open, send interrupt first
    if (loading) {
      sendBridgeEvent('interrupt_session');
    }
    clearLiveSessionSnapshot();
    beginSessionTransition(null, null);
    sendBridgeEvent('create_new_session');
    pendingActionRef.current = null;
  }, [beginSessionTransition, clearLiveSessionSnapshot, loading]);

  // Cancel new session
  const handleCancelNewSession = useCallback(() => {
    setShowNewSessionConfirm(false);
    pendingActionRef.current = null;
  }, []);

  // Confirm interrupt
  const handleConfirmInterrupt = useCallback(() => {
    setShowInterruptConfirm(false);
    // Send interrupt signal and create new session
    sendBridgeEvent('interrupt_session');
    clearLiveSessionSnapshot();
    beginSessionTransition(null, null);
    sendBridgeEvent('create_new_session');
    pendingActionRef.current = null;
  }, [beginSessionTransition, clearLiveSessionSnapshot]);

  // Cancel interrupt
  const handleCancelInterrupt = useCallback(() => {
    setShowInterruptConfirm(false);
    pendingActionRef.current = null;
  }, []);

  // Load history session
  const loadHistorySession = useCallback((sessionId: string, provider?: string) => {
    // [FIX] Send interrupt signal if AI is responding
    if (loading) {
      sendBridgeEvent('interrupt_session');
    }

    // Snapshot whatever was on screen before this history detour so the user can
    // get back to it (see returnToLiveSession). Skip if we're already mid-detour —
    // browsing several history items in a row must keep pointing back at the
    // original live session, not the last-viewed history item.
    if (liveSessionSnapshotRef.current === null) {
      const liveProvider =
        currentProviderRef.current
        || historyDataRef.current?.sessions?.find(s => s.sessionId === currentSessionId)?.provider
        || undefined;
      liveSessionSnapshotRef.current = {
        sessionId: currentSessionId,
        title: customSessionTitle,
        messages,
        provider: liveProvider,
      };
      setHasReturnableSession(true);
    }

    const resolvedProvider = provider
      || historyDataRef.current?.sessions?.find(s => s.sessionId === sessionId)?.provider
      || 'claude';
    const session = historyDataRef.current?.sessions?.find(s =>
      s.sessionId === sessionId && (s.provider || 'claude') === resolvedProvider
    ) || historyDataRef.current?.sessions?.find(s => s.sessionId === sessionId);
    beginSessionTransition(sessionId, session?.title ?? null);
    sendBridgeEvent('set_provider', resolvedProvider);
    sendBridgeEvent('load_session', JSON.stringify({
      sessionId,
      provider: resolvedProvider,
    }));
    setCurrentView('chat');
  }, [beginSessionTransition, currentSessionId, customSessionTitle, loading, messages, setCurrentView]);

  // Restores the session that was active before the user opened a history item.
  // Persisted sessions are re-fetched from disk (more up to date than the
  // in-memory snapshot); unsaved/new sessions have nothing to re-fetch, so the
  // snapshot is restored directly.
  const returnToLiveSession = useCallback(() => {
    const snapshot = liveSessionSnapshotRef.current;
    if (!snapshot) return;
    liveSessionSnapshotRef.current = null;
    setHasReturnableSession(false);

    if (snapshot.sessionId) {
      const resolvedProvider =
        snapshot.provider
        || historyDataRef.current?.sessions?.find(s => s.sessionId === snapshot.sessionId)?.provider
        || 'claude';
      beginSessionTransition(snapshot.sessionId, snapshot.title);
      sendBridgeEvent('set_provider', resolvedProvider);
      sendBridgeEvent('load_session', JSON.stringify({
        sessionId: snapshot.sessionId,
        provider: resolvedProvider,
      }));
    } else {
      if (typeof window.__resetTransientUiState === 'function') {
        window.__resetTransientUiState();
      }
      setCurrentSessionId(null);
      setCustomSessionTitle(snapshot.title);
      setMessages(snapshot.messages);
    }
    setCurrentView('chat');
  }, [beginSessionTransition, setCurrentSessionId, setCustomSessionTitle, setCurrentView, setMessages]);

  const historyDeletion = useHistoryDeletion({
    historyData, currentSessionId, currentView, currentProvider, loading, setHistoryData, addToast, t,
    onDeleteCurrent() {
      clearLiveSessionSnapshot();
      beginSessionTransition(null, null);
      suppressNextStatusToastRef.current = true;
      sendBridgeEvent('create_new_session');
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
        session.sessionId === sessionId ? { ...session, title: newTitle } : session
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
