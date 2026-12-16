import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import HistoryView from './components/history/HistoryView';
import SettingsView from './components/settings';
import { savePageState } from './contexts/pageState';
import { usePageStatus } from './hooks/usePageStatus';
import { sendBridgeEvent } from './utils/bridge';
import {
  preloadSlashCommands, forceRefreshPrompts, resetFileReferenceState, resetAgentsState,
  resetPromptsState, resetSlashCommandsState, resetDollarCommandsState, setupDollarCommandsCallback,
} from './components/ChatInputBox/providers';
import {
  useScrollBehavior,
  useSessionManagement,
  useStreamingMessages,
  useWindowCallbacks,
  useRewindHandlers,
  useHistoryLoader,
  useMessageQueue,
  useThemeInit,
  useContextActions,
  useMessageProcessing,
  useMessageSender,
  useModelProviderState,
  useChatComputations,
} from './hooks';
import {
  NEW_SESSION_COMMANDS,
  RESUME_COMMANDS,
  PLAN_COMMANDS,
  CONTEXT_COMMANDS,
} from './hooks/useMessageSender';
import { applyDiffTheme, getStoredDiffTheme } from './utils/diffTheme';
import { detectIdeThemeFromDom } from './utils/detectIdeTheme';
import type { Attachment, ChatInputBoxHandle, PermissionMode } from './components/ChatInputBox/types';
import { ToastContainer } from './components/Toast';
import { ChatHeader } from './components/ChatHeader';
import { ChatScreen } from './components/ChatScreen';
import type { MessageListRevealHandle } from './components/ConversationSearch/types';
import { useSubagentContextValues, useSetTaskEvents } from './contexts/SubagentContext';
import { useMessages } from './contexts/MessagesContext';
import { useSession } from './contexts/SessionContext';
import { useUIState } from './contexts/UIStateContext';
import { useDialogs } from './contexts/DialogContext';
import { AppDialogs } from './components/AppDialogs';
import { DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS } from './utils/permissionDialogTimeout';
import { DEFAULT_STREAM_STALL_TIMEOUT_SECONDS } from './utils/streamStallTimeout';

const App = () => {
  const { t } = useTranslation();

  // ── Dialog management (extracted to DialogContext, stage 4 of TASK-P1-01) ──
  // Open* / set* are still needed by hooks (useWindowCallbacks, useRewindHandlers).
  // Display state (permissionDialogOpen / askUserQuestionDialogOpen / etc.) is
  // consumed directly inside <AppDialogs> via useDialogs().
  const {
    openPermissionDialog,
    forceClosePermissionDialog,
    forceCloseAskUserQuestionDialog,
    forceClosePlanApprovalDialog,
    openAskUserQuestionDialog,
    openPlanApprovalDialog,
    openContextUsageDialog,
    updateContextUsageData,
    closeContextUsageDialog,
    setRewindDialogOpen, setCurrentRewindRequest,
    isRewinding, setIsRewinding, setRewindSelectDialogOpen,
  } = useDialogs();

  // ── Messages flow state (extracted to MessagesContext, stage 1 of TASK-P1-01) ──
  // Display state (loadingStartTime / isThinking) is consumed inside <ChatScreen>.
  const {
    messages, setMessages,
    subagentHistories, setSubagentHistories,
    setStatus,
    loading, setLoading, setLoadingStartTime,
    setIsThinking,
    streamingActive, setStreamingActive,
  } = useMessages();

  // task_events live in TaskEventProvider (SubagentContext) so updates do not
  // re-render every MessagesContext consumer (v0.4.8 async subagent tracking).
  const setTaskEvents = useSetTaskEvents();

  // ── Session state (extracted to SessionContext, stage 2 of TASK-P1-01) ──
  const {
    currentSessionId, setCurrentSessionId,
    customSessionTitle, setCustomSessionTitle,
    historyData, setHistoryData,
    currentSessionIdRef, customSessionTitleRef,
  } = useSession();

  // ── UI state (extracted to UIStateContext, stage 3 of TASK-P1-01) ──
  // Dialog visibility (addModelDialog / changelog) is consumed inside AppDialogs.
  const {
    currentView, setCurrentView, setDraftInput,
    settingsInitialTab, setSettingsInitialTab,
    settingsProviderSubTab, setSettingsProviderSubTab,
    toasts, addToast, dismissToast, clearToasts,
    contextInfo, setContextInfo,
    searchOpen, setSearchOpen,
  } = useUIState();

  // ── Permission dialog timeout (synced with backend config) ──
  const [permissionDialogTimeoutSeconds, setPermissionDialogTimeoutSeconds] = useState(DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS);
  // ── Stream stall timeout (seconds of no streaming activity) ──
  const [streamStallTimeoutSeconds, setStreamStallTimeoutSeconds] = useState(DEFAULT_STREAM_STALL_TIMEOUT_SECONDS);

  // ── Local refs (don't trigger re-render, kept in App.tsx) ──
  const isFirstMountRef = useRef(true);
  const chatInputRef = useRef<ChatInputBoxHandle>(null);

  // StatusPanel collapse state — kept in App.tsx because forceStatusUpdate is
  // intentionally local: a tiny re-render trigger paired with userCollapsedRef.
  const userCollapsedRef = useRef(false);
  const [, forceStatusUpdate] = useState(0);

  // Message anchor node registry for anchor rail navigation
  const messageNodeMapRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const [anchorCollapsedCount, setAnchorCollapsedCount] = useState(0);
  const handleMessageNodeRef = useCallback((id: string, node: HTMLDivElement | null) => {
    if (node) { messageNodeMapRef.current.set(id, node); }
    else { messageNodeMapRef.current.delete(id); }
  }, []);

  // Imperative handle for the in-page search panel to expand collapsed earlier messages.
  const messageListRef = useRef<MessageListRevealHandle | null>(null);

  // ── Theme & context actions ──
  useThemeInit();
  useContextActions();

  // Apply diff theme on app startup so diff styles work before opening Settings.
  useEffect(() => {
    const ideTheme = detectIdeThemeFromDom() ?? window.__INITIAL_IDE_THEME__ ?? null;
    applyDiffTheme(getStoredDiffTheme(), ideTheme);
  }, []);

  // ── Scroll behavior ──
  const {
    messagesContainerRef, messagesEndRef, inputAreaRef,
    isUserAtBottomRef, isAutoScrollingRef, userPausedRef,
  } = useScrollBehavior({ currentView, messages, loading, streamingActive });

  // ── Streaming messages ──
  const {
    streamingContentRef, streamingThinkingRef, isStreamingRef, useBackendStreamingRenderRef,
    streamingMessageIndexRef, contentUpdateTimeoutRef, thinkingUpdateTimeoutRef,
    lastContentUpdateRef, lastThinkingUpdateRef, autoExpandedThinkingKeysRef,
    streamingTurnIdRef, turnIdCounterRef, recordStreamingBlockReset,
    clearStreamingBlockResets,
    findLastAssistantIndex, extractRawBlocks,
    getOrCreateStreamingAssistantIndex, patchAssistantForStreaming,
  } = useStreamingMessages();

  // (Toast helpers moved to UIStateContext)

  // ── Model/Provider state ──
  const {
    currentProvider, selectedModel, permissionMode,
    selectedAgent, sdkStatusLoaded, currentSdkInstalled,
    codexNativeAutoReviewAvailable,
    currentProviderRef,
    activeProviderConfig, claudeSettingsAlwaysThinkingEnabled,
    reasoningEffort, codexFastMode, streamingEnabledSetting, sendShortcut, autoOpenFileEnabled,
    dshPreset,
    longContextEnabled,
    usagePercentage, usageUsedTokens, usageMaxTokens,
    setPermissionMode,
    setClaudePermissionMode, setCodexPermissionMode,
    setSelectedClaudeModel, setSelectedCodexModel,
    setProviderConfigVersion, setActiveProviderConfig,
    setClaudeSettingsAlwaysThinkingEnabled, setStreamingEnabledSetting,
    setSendShortcut, setAutoOpenFileEnabled,
    setSdkStatus, setSdkStatusLoaded, setSelectedAgent,
    setUsagePercentage, setUsageUsedTokens, setUsageMaxTokens,
    syncActiveProviderModelMapping,
    handleModeSelect, handleModelSelect, handleProviderSelect,
    handleReasoningChange, handleCodexFastModeChange, handleAgentSelect, handleToggleThinking,
    handleDshPresetChange,
    handleStreamingEnabledChange, handleSendShortcutChange,
    handleAutoOpenFileEnabledChange, handleLongContextChange,
  } = useModelProviderState({ addToast, t });

  // ── Global drag event interception ──
  // Block accidental external file drops on the rest of the webview (which can
  // navigate / show a no-op). Chat input (.chat-input-box) is a deliberate drop
  // zone and must keep receiving dragover/drop events.
  useEffect(() => {
    const preventExternalDrop = (e: DragEvent) => {
      const types = Array.from(e.dataTransfer?.types ?? []);
      const isExternalDrop =
        types.includes('Files') ||
        types.includes('text/uri-list') ||
        types.includes('application/vnd.code.uri-list') ||
        types.includes('resourceurls');
      if (!isExternalDrop) return;
      const target = e.target;
      if (target instanceof Element && target.closest('.chat-input-box')) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    document.addEventListener('dragover', preventExternalDrop);
    document.addEventListener('drop', preventExternalDrop);
    document.addEventListener('dragenter', preventExternalDrop);
    return () => {
      document.removeEventListener('dragover', preventExternalDrop);
      document.removeEventListener('drop', preventExternalDrop);
      document.removeEventListener('dragenter', preventExternalDrop);
    };
  }, []);

  // ── Close in-conversation search panel when navigating away from chat ──
  // Split from the hotkey effect below so that toggling `searchOpen` does
  // NOT rebind the global keydown listener every time the panel opens/closes.
  useEffect(() => {
    if (currentView !== 'chat' && searchOpen) {
      setSearchOpen(false);
    }
  }, [currentView, searchOpen, setSearchOpen]);

  // ── In-conversation search hotkey (Cmd+F on macOS, Ctrl+F elsewhere) ──
  // Only active in chat view. Settings / history use their own search
  // (HistoryFilters) or none at all — we deliberately let the platform
  // handle Cmd+F there.
  //
  // We deliberately listen for ONLY the platform-appropriate modifier:
  // macOS users use Ctrl+F as the Emacs-style "forward-char" cursor move,
  // so we MUST NOT capture Ctrl+F on macOS. This is a real regression
  // surfaced by code review.
  //
  // Platform detection prefers `navigator.userAgentData.platform` (modern,
  // non-deprecated) and falls back to `userAgent` string sniffing for
  // JCEF / older Chromium where userAgentData may be unavailable.
  // `navigator.platform` is intentionally NOT used — it is deprecated and
  // returns inconsistent values inside JCEF.
  useEffect(() => {
    if (currentView !== 'chat') return;
    const isMac = (() => {
      if (typeof navigator === 'undefined') return false;
      const uaData = (navigator as Navigator & {
        userAgentData?: { platform?: string };
      }).userAgentData;
      const platform = uaData?.platform ?? navigator.userAgent ?? '';
      return /mac|iphone|ipad|ipod/i.test(platform);
    })();
    const handler = (e: KeyboardEvent) => {
      const key = e.key;
      if (key !== 'f' && key !== 'F') return;
      const isFind = isMac ? (e.metaKey && !e.ctrlKey) : (e.ctrlKey && !e.metaKey);
      if (!isFind) return;
      // Don't fight IME composition.
      if (e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      setSearchOpen(true);
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
    // setSearchOpen is a stable useState setter; intentionally omitted from
    // deps so we don't rebind the global listener on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentView]);

  // ── Slash command preloading ──
  useEffect(() => {
    preloadSlashCommands();
    forceRefreshPrompts();
    const retryTimer = setTimeout(() => { forceRefreshPrompts(); }, 1000);
    return () => clearTimeout(retryTimer);
  }, []);

  useEffect(() => {
    if (isFirstMountRef.current) { isFirstMountRef.current = false; return; }
    if (currentView === 'chat') { forceRefreshPrompts(); }
  }, [currentView]);

  // Ref indirection breaks a hook-ordering cycle: useSessionManagement wants the
  // message queue's clearQueue, but that hook sits further down the chain
  // (useMessageQueue needs executeMessage, which needs forceCreateNewSession
  // from useSessionManagement). The stable wrapper keeps beginSessionTransition's
  // useCallback from re-creating on every render.
  const clearMessageQueueRef = useRef<() => void>(() => {});
  const clearQueuedMessages = useCallback(() => {
    clearMessageQueueRef.current();
  }, []);

  const [bindingRevision, setBindingRevision] = useState(0);
  const onTransitionAccepted = useCallback((provider?: string, workspaceChanged = false) => {
    // An old file reader or debounced input belongs to the retired editor.
    savePageState({ attachments: [], draft: '', queue: [] });
    setDraftInput('');
    setSubagentHistories({});
    setTaskEvents({});
    setBindingRevision(previous => previous + 1);
    if (workspaceChanged) {
      setContextInfo(null);
      setSelectedAgent(null);
      setSearchOpen(false);
      setRewindDialogOpen(false);
      setRewindSelectDialogOpen(false);
      setCurrentRewindRequest(null);
      setIsRewinding(false);
      closeContextUsageDialog();
      resetFileReferenceState();
      resetAgentsState();
      resetSlashCommandsState();
      resetDollarCommandsState();
      setupDollarCommandsCallback();
      resetPromptsState();
      forceRefreshPrompts();
    }
    if (provider && provider !== currentProvider) handleProviderSelect(provider);
  }, [currentProvider, handleProviderSelect, setDraftInput, setSubagentHistories, setTaskEvents,
    setContextInfo, setSelectedAgent, setSearchOpen, setRewindDialogOpen, setRewindSelectDialogOpen,
    setCurrentRewindRequest, setIsRewinding, closeContextUsageDialog]);

  // ── Session management ──
  const {
    showNewSessionConfirm, showInterruptConfirm,
    suppressNextStatusToastRef,
    createNewSession, forceCreateNewSession,
    forceCreateNewSessionWithProvider,
    handleConfirmNewSession, handleCancelNewSession,
    handleConfirmInterrupt, handleCancelInterrupt,
    loadHistorySession, hasReturnableSession, returnToLiveSession,
    deleteHistorySession, deleteHistorySessions, pendingHistoryDeletes, exportHistorySession,
    toggleFavoriteSession, updateHistoryTitle, applyHistoryTitleLocal, convertToCliSession,
  } = useSessionManagement({
    messages, loading, historyData, currentSessionId, customSessionTitle, currentView,
    currentProvider,
    setHistoryData, setMessages, setCurrentView, setCurrentSessionId,
    setCustomSessionTitle, setUsagePercentage, setUsageUsedTokens, setUsageMaxTokens,
    setStatus, setLoading, setIsThinking, setStreamingActive,
    clearToasts, addToast, t,
    clearQueuedMessages, onTransitionAccepted,
  });

  useHistoryLoader({ currentView, currentProvider });

  // ── Window callbacks (bridge communication) ──
  useWindowCallbacks({
    t, addToast, clearToasts,
    setMessages, setStatus, setLoading, setLoadingStartTime,
    setIsThinking, setStreamingActive, setHistoryData,
    setCurrentSessionId, setUsagePercentage, setUsageUsedTokens, setUsageMaxTokens,
    setPermissionMode, setClaudePermissionMode, setCodexPermissionMode,
    setSelectedClaudeModel, setSelectedCodexModel,
    setProviderConfigVersion, setActiveProviderConfig,
    setClaudeSettingsAlwaysThinkingEnabled, setStreamingEnabledSetting,
    setSendShortcut, setAutoOpenFileEnabled,
    setSdkStatus, setSdkStatusLoaded,
    setIsRewinding, setRewindDialogOpen, setCurrentRewindRequest,
    setContextInfo, setSelectedAgent,
    setSubagentHistories,
    setTaskEvents,
    forceClosePermissionDialog, forceCloseAskUserQuestionDialog, forceClosePlanApprovalDialog,
    currentProviderRef, messagesContainerRef, isUserAtBottomRef, userPausedRef,
    suppressNextStatusToastRef,
    streamingContentRef, streamingThinkingRef, isStreamingRef, useBackendStreamingRenderRef,
    autoExpandedThinkingKeysRef,
    streamingMessageIndexRef,
    streamingTurnIdRef, turnIdCounterRef, recordStreamingBlockReset,
    clearStreamingBlockResets,
    lastContentUpdateRef, contentUpdateTimeoutRef,
    lastThinkingUpdateRef, thinkingUpdateTimeoutRef,
    findLastAssistantIndex, extractRawBlocks,
    getOrCreateStreamingAssistantIndex, patchAssistantForStreaming,
    syncActiveProviderModelMapping,
    openPermissionDialog, openAskUserQuestionDialog, openPlanApprovalDialog,
    openContextUsageDialog, updateContextUsageData,
    closeContextUsageDialog,
    customSessionTitleRef, currentSessionIdRef, updateHistoryTitle, applyHistoryTitleLocal,
    setCustomSessionTitle,
    setPermissionDialogTimeoutSeconds,
    setStreamStallTimeoutSeconds,
    clearQueuedMessages,
  });

  // ── Message processing ──
  const {
    getMessageText, getContentBlocks,
    mergedMessages,
  } = useMessageProcessing({ messages, currentSessionId, t });

  // ── Message sender ──
  const {
    handleSubmit: hookHandleSubmit,
    executeMessage,
    interruptSession,
  } = useMessageSender({
    t, addToast,
    currentProvider, selectedModel, permissionMode, reasoningEffort, selectedAgent, currentSessionId, codexFastMode, streamingEnabledSetting,
    codexNativeAutoReviewAvailable,
    dshPreset,
    sdkStatusLoaded, currentSdkInstalled,
    bindingRevision, chatInputRef, messagesContainerRef,
    isUserAtBottomRef, userPausedRef, isStreamingRef,
    setMessages, setLoading, setLoadingStartTime, setStreamingActive,
    setSettingsInitialTab, setCurrentView,
    forceCreateNewSession,
    handleModeSelect,
    longContextEnabled,
    openContextUsageDialog,
    closeContextUsageDialog,
    contextBarFile: contextInfo?.raw?.replace(/^@/, '') || contextInfo?.file || null,
    autoOpenFileEnabled,
  });

  // ── Message queue ──
  const {
    queue: messageQueue,
    enqueue: enqueueMessage,
    dequeue: dequeueMessage,
    clearQueue,
  } = useMessageQueue({ isLoading: loading, onExecute: executeMessage });

  // Point the session-transition indirection at the real clearQueue.
  useEffect(() => {
    clearMessageQueueRef.current = clearQueue;
  }, [clearQueue]);

  // handleSubmit with queue support (new session and local commands bypass loading check)
  const handleSubmit = useCallback((content: string, attachments?: Attachment[]) => {
    const text = content.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
    if (!text && !hasAttachments) return;
    // Local commands work even while loading
    if (text.startsWith('/')) {
      const command = text.split(/\s+/)[0].toLowerCase();
      // New session commands
      if (NEW_SESSION_COMMANDS.has(command)) {
        return forceCreateNewSession();
      }
      // /resume - open history view
      if (RESUME_COMMANDS.has(command)) {
        setCurrentView('history');
        return;
      }
      // /plan - switch to plan mode (Claude only; Codex sends as normal text)
      if (PLAN_COMMANDS.has(command) && currentProvider === 'claude') {
        handleModeSelect('plan');
        addToast(t('chat.planModeEnabled', { defaultValue: 'Plan mode enabled' }), 'info');
        return;
      }
      // /context - handled locally even while loading
      if (CONTEXT_COMMANDS.has(command)) {
        hookHandleSubmit(content, attachments);
        return;
      }
    }
    // If loading, add to queue
    if (loading) {
      enqueueMessage(content, attachments);
      return;
    }
    return hookHandleSubmit(content, attachments);
  }, [loading, enqueueMessage, hookHandleSubmit, forceCreateNewSession, currentProvider, handleModeSelect, setCurrentView, addToast, t]);

  // ── Chat-view computations (stage 5 of TASK-P1-01) ──
  const {
    findToolResult, getToolResultRaw,
    fileChangeMgmt,
    filteredFileChanges, subagents, globalTodos, rewindableMessages, sessionTitle,
  } = useChatComputations({
    t, messages, mergedMessages, customSessionTitle, streamingActive, currentProvider,
    currentSessionId, currentSessionIdRef, subagentHistories,
    getMessageText, getContentBlocks,
  });

  usePageStatus(currentSessionId, loading, sessionTitle);

  const { handleUndoFile, handleDiscardAll: handleDiscardAllRaw, handleKeepAll } = fileChangeMgmt;
  const onDiscardAll = useCallback(
    () => { handleDiscardAllRaw(filteredFileChanges); },
    [handleDiscardAllRaw, filteredFileChanges],
  );

  // Stabilize context value references for SubagentContext consumers.
  const { subagentHistoryCtxValue, sessionIdCtxValue } = useSubagentContextValues(subagentHistories, currentSessionId, currentProvider);

  const handleNavigateToProviderSettings = useCallback(() => {
    setSettingsInitialTab('providers');
    setCurrentView('settings');
  }, [setSettingsInitialTab, setCurrentView]);

  // ── Rewind handlers ──
  const {
    handleRewindConfirm, handleRewindCancel,
    handleOpenRewindSelectDialog, handleRewindSelect, handleRewindSelectCancel,
  } = useRewindHandlers({
    t, addToast, currentSessionId, mergedMessages, getMessageText,
    setCurrentRewindRequest, setRewindDialogOpen, setRewindSelectDialogOpen,
    setIsRewinding, isRewinding,
  });

  const statusPanelExpanded = !userCollapsedRef.current;

  // ── Render ──
  return (
    <>
      <ToastContainer messages={toasts} onDismiss={dismissToast} />
      <ChatHeader
        currentView={currentView}
        sessionTitle={sessionTitle}
        t={t}
        onBack={() => setCurrentView('chat')}
        onNewSession={createNewSession}
        onNewTab={() => sendBridgeEvent('create_new_tab')}
        onHistory={() => setCurrentView('history')}
        onSettings={() => {
          setSettingsInitialTab(undefined);
          setSettingsProviderSubTab(undefined);
          setCurrentView('settings');
        }}
        onOpenSearch={() => setSearchOpen(true)}
        canReturnToLiveSession={hasReturnableSession}
        onReturnToLiveSession={returnToLiveSession}
        titleEditable
        onTitleChange={(newTitle) => {
          setCustomSessionTitle(newTitle);
          if (currentSessionId) {
            updateHistoryTitle(currentSessionId, newTitle);
          }
        }}
      />

      {currentView === 'settings' ? (
        <SettingsView
          onClose={() => setCurrentView('chat')}
          initialTab={settingsInitialTab}
          initialProviderSubTab={settingsProviderSubTab}
          currentProvider={currentProvider}
          streamingEnabled={streamingEnabledSetting}
          onStreamingEnabledChange={handleStreamingEnabledChange}
          sendShortcut={sendShortcut}
          onSendShortcutChange={handleSendShortcutChange}
          autoOpenFileEnabled={autoOpenFileEnabled}
          onAutoOpenFileEnabledChange={handleAutoOpenFileEnabledChange}
          permissionDialogTimeoutSeconds={permissionDialogTimeoutSeconds}
          onPermissionDialogTimeoutChange={setPermissionDialogTimeoutSeconds}
          streamStallTimeoutSeconds={streamStallTimeoutSeconds}
          onStreamStallTimeoutChange={setStreamStallTimeoutSeconds}
        />
      ) : currentView === 'chat' ? (
        <ChatScreen
          key={bindingRevision}
          mergedMessages={mergedMessages}
          getMessageText={getMessageText}
          getContentBlocks={getContentBlocks}
          findToolResult={findToolResult}
          getToolResultRaw={getToolResultRaw}
          subagents={subagents}
          globalTodos={globalTodos}
          filteredFileChanges={filteredFileChanges}
          subagentHistoryCtxValue={subagentHistoryCtxValue}
          sessionIdCtxValue={sessionIdCtxValue}
          chatInputRef={chatInputRef}
          messagesContainerRef={messagesContainerRef}
          messagesEndRef={messagesEndRef}
          inputAreaRef={inputAreaRef}
          messageNodeMapRef={messageNodeMapRef}
          userCollapsedRef={userCollapsedRef}
          messageListRef={messageListRef}
          isAutoScrollingRef={isAutoScrollingRef}
          anchorCollapsedCount={anchorCollapsedCount}
          setAnchorCollapsedCount={setAnchorCollapsedCount}
          onMessageNodeRef={handleMessageNodeRef}
          statusPanelExpanded={statusPanelExpanded}
          forceStatusUpdate={forceStatusUpdate}
          onUndoFile={handleUndoFile}
          onDiscardAll={onDiscardAll}
          onKeepAll={handleKeepAll}
          onSubmit={handleSubmit}
          onInterrupt={interruptSession}
          onRewind={handleOpenRewindSelectDialog}
          onNavigateToProviderSettings={handleNavigateToProviderSettings}
          onProviderSelect={forceCreateNewSessionWithProvider}
          currentProvider={currentProvider}
          selectedModel={selectedModel}
          permissionMode={permissionMode}
          codexNativeAutoReviewAvailable={codexNativeAutoReviewAvailable}
          selectedAgent={selectedAgent}
          sdkStatusLoaded={sdkStatusLoaded}
          currentSdkInstalled={currentSdkInstalled}
          activeProviderConfig={activeProviderConfig}
          claudeSettingsAlwaysThinkingEnabled={claudeSettingsAlwaysThinkingEnabled}
          reasoningEffort={reasoningEffort}
          codexFastMode={codexFastMode}
          dshPreset={dshPreset}
          streamingEnabledSetting={streamingEnabledSetting}
          sendShortcut={sendShortcut}
          autoOpenFileEnabled={autoOpenFileEnabled}
          longContextEnabled={longContextEnabled}
          usagePercentage={usagePercentage}
          usageUsedTokens={usageUsedTokens}
          usageMaxTokens={usageMaxTokens}
          onModeSelect={handleModeSelect}
          onModelSelect={handleModelSelect}
          onAgentSelect={handleAgentSelect}
          onReasoningChange={handleReasoningChange}
          onCodexFastModeChange={handleCodexFastModeChange}
          onDshPresetChange={handleDshPresetChange}
          onToggleThinking={handleToggleThinking}
          onStreamingEnabledChange={handleStreamingEnabledChange}
          onAutoOpenFileEnabledChange={handleAutoOpenFileEnabledChange}
          onLongContextChange={handleLongContextChange}
          messageQueue={messageQueue}
          onRemoveFromQueue={dequeueMessage}
        />
      ) : (
        <HistoryView
          historyData={historyData}
          currentProvider={currentProvider}
          currentSessionId={currentSessionId}
          onLoadSession={loadHistorySession}
          pendingHistoryDeletes={pendingHistoryDeletes}
          onDeleteSession={deleteHistorySession}
          onDeleteSessions={deleteHistorySessions}
          onExportSession={exportHistorySession}
          onToggleFavorite={toggleFavoriteSession}
          onUpdateTitle={(id, title) => updateHistoryTitle(id, title, 'history')}
          onConvertToCliSession={convertToCliSession}
        />
      )}

      <div id="image-preview-root" />

      <AppDialogs
        showNewSessionConfirm={showNewSessionConfirm}
        onConfirmNewSession={handleConfirmNewSession}
        onCancelNewSession={handleCancelNewSession}
        showInterruptConfirm={showInterruptConfirm}
        onConfirmInterrupt={handleConfirmInterrupt}
        onCancelInterrupt={handleCancelInterrupt}
        rewindableMessages={rewindableMessages}
        onRewindSelect={handleRewindSelect}
        onRewindSelectCancel={handleRewindSelectCancel}
        onRewindConfirm={handleRewindConfirm}
        onRewindCancel={handleRewindCancel}
        currentProvider={currentProvider}
        permissionDialogTimeoutSeconds={permissionDialogTimeoutSeconds}
        onPlanApprovalModeChange={(mode) => handleModeSelect(mode as PermissionMode)}
      />
    </>
  );
};

export default App;
