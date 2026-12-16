import { useCallback, useEffect, useRef, type RefObject } from 'react';
import type { TFunction } from 'i18next';
import { requestChatEvent, sendBridgeEvent } from '../utils/bridge';
import type { ClaudeContentBlock, ClaudeMessage } from '../types';
import {
  EFFORT_SUPPORTED_CLAUDE_MODELS,
  apply1MContextSuffix,
} from '../components/ChatInputBox/types';
import type { Attachment, ChatInputBoxHandle, PermissionMode, ReasoningEffort, SelectedAgent, CodexFastMode } from '../components/ChatInputBox/types';
import type { ViewMode } from './useModelProviderState';
import { isCliOnlyProvider } from './providers/cliProviders';

/**
 * Command sets for local handling (shared with App.tsx to avoid duplication)
 */
export const NEW_SESSION_COMMANDS = new Set(['/new', '/clear', '/reset']);
export const RESUME_COMMANDS = new Set(['/resume', '/continue']);
export const PLAN_COMMANDS = new Set(['/plan']);
export const CONTEXT_COMMANDS = new Set(['/context']);

// Hoisted regex to avoid creating new RegExp on every call
const WHITESPACE_REGEX = /\s+/;

function createContextUsageRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `context-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function shouldSendReasoningEffort(provider: string, model: string): boolean {
  if (provider !== 'claude') {
    return true;
  }
  return EFFORT_SUPPORTED_CLAUDE_MODELS.has(model);
}

export interface UseMessageSenderOptions {
  t: TFunction;
  addToast: (message: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  currentProvider: string;
  selectedModel: string;
  permissionMode: PermissionMode;
  reasoningEffort: ReasoningEffort;
  codexFastMode: CodexFastMode;
  /** Codex native auto-review support (SDK floor). When explicitly false, an
   *  'auto' permission request degrades to 'default' like 'plan' does. */
  codexNativeAutoReviewAvailable?: boolean;
  dshPreset?: string;
  streamingEnabledSetting: boolean;
  selectedAgent: SelectedAgent | null;
  currentSessionId: string | null;
  sdkStatusLoaded: boolean;
  currentSdkInstalled: boolean;
  bindingRevision?: number;
  chatInputRef: RefObject<ChatInputBoxHandle | null>;
  messagesContainerRef: RefObject<HTMLDivElement | null>;
  isUserAtBottomRef: RefObject<boolean>;
  userPausedRef: RefObject<boolean>;
  isStreamingRef: RefObject<boolean>;
  setMessages: React.Dispatch<React.SetStateAction<ClaudeMessage[]>>;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setLoadingStartTime: React.Dispatch<React.SetStateAction<number | null>>;
  setStreamingActive: React.Dispatch<React.SetStateAction<boolean>>;
  setSettingsInitialTab: (tab: 'dependencies') => void;
  setCurrentView: React.Dispatch<React.SetStateAction<ViewMode>>;
  forceCreateNewSession: () => boolean | Promise<boolean> | void;
  handleModeSelect?: (mode: PermissionMode) => void;
  longContextEnabled?: boolean;
  openContextUsageDialog: (requestId?: string | null, loading?: boolean) => void;
  closeContextUsageDialog: (requestId?: string | null) => boolean;
  /** ContextBar selected file path (with optional #Lx-y), when auto-open-file is on */
  contextBarFile?: string | null;
  autoOpenFileEnabled?: boolean;
}

/**
 * Handles message building, validation, and sending to the backend.
 */
export function useMessageSender({
  t,
  addToast,
  currentProvider,
  selectedModel,
  permissionMode,
  reasoningEffort,
  codexFastMode,
  codexNativeAutoReviewAvailable,
  dshPreset,
  streamingEnabledSetting,
  selectedAgent,
  currentSessionId,
  sdkStatusLoaded,
  currentSdkInstalled,
  bindingRevision,
  chatInputRef,
  messagesContainerRef,
  isUserAtBottomRef,
  userPausedRef,
  isStreamingRef,
  setMessages,
  setLoading,
  setLoadingStartTime,
  setStreamingActive,
  setSettingsInitialTab,
  setCurrentView,
  forceCreateNewSession,
  handleModeSelect,
  longContextEnabled,
  openContextUsageDialog,
  closeContextUsageDialog,
  contextBarFile = null,
  autoOpenFileEnabled = false,
}: UseMessageSenderOptions) {
  const pending = useRef<symbol | null>(null);
  useEffect(() => () => { pending.current = null; }, [bindingRevision]);

  /**
   * Check for local-handled slash commands (/resume, /plan)
   * Returns true if the command was handled locally
   * Note: This is also checked in App.tsx handleSubmit to bypass loading queue
   */
  const checkLocalCommand = useCallback((text: string): boolean => {
    if (!text.startsWith('/')) return false;
    const command = text.split(/\s+/)[0].toLowerCase();

    // /resume - open history view
    if (RESUME_COMMANDS.has(command)) {
      setCurrentView('history');
      return true;
    }

    // /plan - switch to plan mode (Claude only; Codex sends as normal text)
    if (PLAN_COMMANDS.has(command) && currentProvider === 'claude') {
      if (handleModeSelect) {
        handleModeSelect('plan');
        addToast(t('chat.planModeEnabled', { defaultValue: 'Plan mode enabled' }), 'info');
      }
      return true;
    }

    return false;
  }, [setCurrentView, handleModeSelect, currentProvider, addToast, t]);

  /**
   * Check for context usage command (/context)
   * Only available for Claude provider. Opens a dialog to display context window usage.
   */
  const checkContextCommand = useCallback((text: string): boolean => {
    if (!text.startsWith('/')) return false;
    const command = text.split(WHITESPACE_REGEX)[0].toLowerCase();
    if (CONTEXT_COMMANDS.has(command)) {
      if (currentProvider !== 'claude') {
        addToast(t('chat.commandProviderOnly', {
          command,
          provider: 'Claude',
          defaultValue: `${command} is only available for Claude provider`,
        }), 'warning');
        return true;
      }

      const requestId = createContextUsageRequestId();

      // Open dialog with loading state immediately
      openContextUsageDialog(requestId, true);

      // Send bridge event to fetch context usage with current model
      // Apply [1m] suffix if long context is enabled so the SDK creates
      // a runtime with the correct context window limit.
      const sent = sendBridgeEvent('get_context_usage', JSON.stringify({
        model: apply1MContextSuffix(selectedModel, longContextEnabled ?? false),
        requestId,
      }));

      if (!sent) {
        closeContextUsageDialog(requestId);
        addToast(t('chat.bridgeUnavailable', {
          defaultValue: 'Bridge is not available right now',
        }), 'error');
      }
      return true;
    }
    return false;
  }, [currentProvider, selectedModel, longContextEnabled, addToast, t, openContextUsageDialog, closeContextUsageDialog]);

  /**
   * Check for unimplemented slash commands
   */
  const checkUnimplementedCommand = useCallback((text: string): boolean => {
    if (!text.startsWith('/')) return false;

    const command = text.split(/\s+/)[0].toLowerCase();
    const unimplementedCommands = ['/plugin', '/plugins'];

    if (unimplementedCommands.includes(command)) {
      const userMessage: ClaudeMessage = {
        type: 'user',
        content: text,
        timestamp: new Date().toISOString(),
      };
      const assistantMessage: ClaudeMessage = {
        type: 'assistant',
        content: t('chat.commandNotImplemented', { command }),
        timestamp: new Date().toISOString(),
      };
      setMessages((prev) => [...prev, userMessage, assistantMessage]);
      return true;
    }
    return false;
  }, [t, setMessages]);

  /**
   * Build content blocks for the user message
   */
  const buildUserContentBlocks = useCallback((
    text: string,
    attachments: Attachment[] | undefined
  ): ClaudeContentBlock[] => {
    const blocks: ClaudeContentBlock[] = [];

    const hasImageAttachments = Array.isArray(attachments) &&
      attachments.some(att => att.mediaType?.startsWith('image/'));

    if (Array.isArray(attachments) && attachments.length > 0) {
      for (const att of attachments) {
        if (att.mediaType?.startsWith('image/')) {
          blocks.push({
            type: 'image',
            src: `data:${att.mediaType};base64,${att.data}`,
            mediaType: att.mediaType,
          });
        } else {
          blocks.push({
            type: 'attachment',
            fileName: att.fileName,
            mediaType: att.mediaType,
          });
        }
      }
    }

    // Filter placeholder text: skip if there are image attachments and text is placeholder
    const isPlaceholderText = text && text.trim().startsWith('[Uploaded ');

    if (text && !(hasImageAttachments && isPlaceholderText)) {
      blocks.push({ type: 'text', text });
    }

    return blocks;
  }, []);

  const sendMessageToBackend = useCallback((text: string, attachments?: Attachment[]) => {
    const hasAttachments = !!attachments?.length;
    const mode = currentProvider === 'codex'
      && (permissionMode === 'plan' || (permissionMode === 'auto' && !codexNativeAutoReviewAvailable))
      ? 'default' : permissionMode;
    const model = currentProvider === 'claude'
      ? apply1MContextSuffix(selectedModel, longContextEnabled ?? false) : selectedModel;
    const tags = chatInputRef.current?.getFileTags() ?? [];
    return requestChatEvent(hasAttachments ? 'send_message_with_attachments' : 'send_message', {
      text,
      ...(hasAttachments && { attachments: attachments.map(({ fileName, mediaType, data }) => ({ fileName, mediaType, data })) }),
      agent: selectedAgent ? { id: selectedAgent.id, name: selectedAgent.name, prompt: selectedAgent.prompt } : null,
      fileTags: tags.length ? tags.map(({ displayPath, absolutePath }) => ({ displayPath, absolutePath })) : null,
      permissionMode: mode,
      streaming: streamingEnabledSetting,
      provider: currentProvider,
      model,
      ...(currentSessionId && { sessionId: currentSessionId, threadId: currentSessionId }),
      ...(shouldSendReasoningEffort(currentProvider, selectedModel) && { reasoningEffort }),
      ...(autoOpenFileEnabled && contextBarFile && { contextBarFile }),
      ...(currentProvider === 'dsh' && { dshPreset: dshPreset || '' }),
      codexFastMode,
    });
  }, [
    autoOpenFileEnabled, chatInputRef, codexFastMode, codexNativeAutoReviewAvailable, contextBarFile,
    currentProvider, currentSessionId, dshPreset, longContextEnabled, permissionMode, selectedAgent,
    selectedModel, reasoningEffort, streamingEnabledSetting,
  ]);

  const canSend = useCallback(() => {
    if (isCliOnlyProvider(currentProvider)) return true;
    if (!sdkStatusLoaded) {
      addToast(t('chat.sdkStatusLoading'), 'info');
      return false;
    }
    if (currentSdkInstalled) return true;
    addToast(
      t('chat.sdkNotInstalled', { provider: currentProvider === 'codex' ? 'Codex' : 'Claude Code' }) + ' ' + t('chat.goInstallSdk'),
      'warning',
    );
    setSettingsInitialTab('dependencies');
    setCurrentView('settings');
    return false;
  }, [currentProvider, sdkStatusLoaded, currentSdkInstalled, setSettingsInitialTab, setCurrentView, t, addToast]);

  const executeMessage = useCallback(async (content: string, attachments?: Attachment[]) => {
    const text = content.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    if ((!text && !attachments?.length) || pending.current || window.__sessionTransitioning || !canSend()) return false;

    // Loading exposes Stop during context collection. Keep the editable draft
    // outside the transcript until this exact submission has been accepted.
    const request = Symbol();
    pending.current = request;
    setLoading(true);
    setLoadingStartTime(Date.now());
    let accepted = false;
    try {
      accepted = await sendMessageToBackend(text, attachments);
    } catch {
      // A stale editor/file tag or unreadable attachment invalidates the whole send.
    }
    if (pending.current !== request) return false;
    pending.current = null;
    if (!accepted) {
      setLoading(false);
      setLoadingStartTime(null);
      addToast(t('chat.sendUnconfirmed', { defaultValue: 'Send not confirmed. Check the conversation before retrying.' }), 'error');
      return false;
    }
    window.__streamEndProcessedTurnId = undefined;
    const userMessage: ClaudeMessage = {
      type: 'user', content: text, timestamp: new Date().toISOString(), isOptimistic: true,
      raw: { message: { content: buildUserContentBlocks(text, attachments) } },
    };
    setMessages(prev => [...prev, userMessage]);
    userPausedRef.current = false;
    isUserAtBottomRef.current = true;
    requestAnimationFrame(() => {
      const container = messagesContainerRef.current;
      if (container) container.scrollTop = container.scrollHeight;
    });
    return true;
  }, [
    canSend, buildUserContentBlocks, sendMessageToBackend, addToast, t,
    setLoading, setLoadingStartTime, setMessages, userPausedRef, isUserAtBottomRef, messagesContainerRef,
  ]);

  /**
   * Handle message submission (from ChatInputBox)
   */
  const handleSubmit = useCallback((content: string, attachments?: Attachment[]) => {
    const text = content.replace(/[\u200B-\u200D\uFEFF]/g, '').trim();
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;

    if (!text && !hasAttachments) return;

    // Check new session commands
    if (NEW_SESSION_COMMANDS.has(text.split(WHITESPACE_REGEX)[0].toLowerCase())) return forceCreateNewSession();

    // Check local-handled commands (/resume, /plan)
    if (checkLocalCommand(text)) return;

    // Check context usage command (/context)
    if (checkContextCommand(text)) return;

    // Check for unimplemented commands
    if (checkUnimplementedCommand(text)) return;

    // Execute message
    return executeMessage(content, attachments);
  }, [forceCreateNewSession, checkLocalCommand, checkContextCommand, checkUnimplementedCommand, executeMessage]);

  /**
   * Interrupt the current session
   */
  const interruptSession = useCallback(() => {
    if (!sendBridgeEvent('interrupt_session')) {
      addToast(t('chat.bridgeUnavailable'), 'error');
      return;
    }
    // Block late CONTENT_DELTA from reviving the turn via ensureStreamingStarted.
    window.__streamHardStopped = true;
    // Once accepted, the owner sends the terminal event. Keep the queue paused
    // until then so cancellation cannot release the next turn prematurely.
    if (!pending.current && window.__ccguiRequest) return;
    pending.current = null;
    setLoading(false);
    setLoadingStartTime(null);
    setStreamingActive(false);
    isStreamingRef.current = false;
  }, [t, addToast, setLoading, setLoadingStartTime, setStreamingActive, isStreamingRef]);

  return {
    handleSubmit,
    executeMessage,
    interruptSession,
  };
}
