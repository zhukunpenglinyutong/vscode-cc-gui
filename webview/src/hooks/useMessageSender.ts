import { useCallback, useMemo, useSyncExternalStore, type RefObject } from 'react';
import type { TFunction } from 'i18next';
import type {
  ChatInputBoxHandle,
  CodexFastMode,
  OmpApprovalMode,
  PermissionMode,
  ReasoningEffort,
  SelectedAgent,
} from '../components/ChatInputBox/types';
import type { UIStateContextValue } from '../contexts/UIStateContext';
import type { QueuedMessage } from './useMessageQueue';
import type { ClaudeMessage } from '../types';
import { sendBridgeEvent } from '../utils/bridge';
import { getClaudeModelMappingPending, subscribeClaudeModelMappingPending } from '../utils/claudeModelMapping';
import { getCodexReasoningCapabilities, subscribeCodexReasoningCapabilities } from '../utils/codexReasoningCapabilities';
import { notifyBridgeUnavailable } from './messageSender/bridge';
import { useMessageSubmit } from './messageSender/commands';
import { useSteerMessage } from './messageSender/steer';
import { useExecuteMessage, usePendingTurn } from './messageSender/turn';
import { codexRequiresManualFileReview } from './modelProviderStateHelpers';
import type { ViewMode } from './useModelProviderState';

export {
  NEW_SESSION_COMMANDS,
  RESUME_COMMANDS,
  PLAN_COMMANDS,
  CONTEXT_COMMANDS,
  CODEX_COMPACT_COMMANDS,
  CODEX_REVIEW_COMMANDS,
  isLocalContextCommand,
} from './messageSender/commands';
export type { SteerMessageOptions } from './messageSender/steer';

export interface UseMessageSenderOptions {
  sessionId?: string | null;
  contextBarFile?: string;
  streaming?: boolean;
  onRefused?: (row: QueuedMessage) => void;
  onQueueReceipt?: (id: string, accepted: boolean) => void;
  t: TFunction;
  addToast: (message: string, type?: 'info' | 'success' | 'warning' | 'error') => void;
  currentProvider: string;
  tabRecoveryApplied?: boolean;
  selectedModel: string;
  permissionMode: PermissionMode;
  reasoningEffort: ReasoningEffort;
  claudeUltracode?: boolean;
  geminiSandbox?: boolean;
  codexFastMode: CodexFastMode;
  codexCollaborationMode?: 'default' | 'plan';
  codexApprovalPreset?: 'request' | 'auto' | 'sandboxed-auto' | 'full-access';
  codexSandboxSelection?: 'read-only' | 'workspace-write' | 'danger-full-access';
  codexNativeAutoReviewAvailable: boolean;
  dshPreset?: string;
  ompApprovalMode?: OmpApprovalMode;
  selectedAgent: SelectedAgent | null;
  sdkStatusLoading: boolean;
  currentSdkInstalled: boolean;
  chatInputRef: RefObject<ChatInputBoxHandle | null>;
  messagesContainerRef: RefObject<HTMLDivElement | null>;
  isUserAtBottomRef: RefObject<boolean>;
  userPausedRef: RefObject<boolean>;
  isStreamingRef: RefObject<boolean>;
  setMessages: React.Dispatch<React.SetStateAction<ClaudeMessage[]>>;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setLoadingStartTime: React.Dispatch<React.SetStateAction<number | null>>;
  setStreamingActive: React.Dispatch<React.SetStateAction<boolean>>;
  setSettingsInitialTab: UIStateContextValue['setSettingsInitialTab'];
  setCurrentView: React.Dispatch<React.SetStateAction<ViewMode>>;
  forceCreateNewSession: () => void;
  handleModeSelect?: (mode: PermissionMode, trackRequest?: (request: Promise<boolean>) => void) => void;
  longContextEnabled?: boolean;
  openContextUsageDialog: (requestId?: string | null, loading?: boolean) => void;
  closeContextUsageDialog: (requestId?: string | null) => boolean;
  startCodexCompaction: () => boolean;
  codexTurnActive?: boolean;
  codexCompactionPending?: boolean;
}

/** Keep queue readiness distinct from the live checks performed by each dispatch. */
export function useMessageSender(options: UseMessageSenderOptions) {
  const {
    currentProvider, selectedModel, permissionMode, reasoningEffort, sdkStatusLoading, currentSdkInstalled,
    codexApprovalPreset: savedCodexPreset = 'request', codexSandboxSelection = 'workspace-write',
    codexTurnActive = false, codexCompactionPending = false,
    t, addToast, setLoading, setLoadingStartTime, setStreamingActive, isStreamingRef,
  } = options;

  // Retry a blocked message when switching to Suggest removes an auto-review conflict.
  const codexApprovalPreset = codexRequiresManualFileReview(permissionMode) ? 'request' : savedCodexPreset;
  // Queued messages stay queued while a restored Ultra choice is unconfirmed.
  const codexCapabilities = useSyncExternalStore(subscribeCodexReasoningCapabilities, getCodexReasoningCapabilities);
  const claudeMappingPending = useSyncExternalStore(subscribeClaudeModelMappingPending, getClaudeModelMappingPending);
  const claudeCapabilitiesPending = currentProvider === 'claude' && claudeMappingPending;
  const reasoningCapabilitiesUnconfirmed = (currentProvider === 'codex' && reasoningEffort === 'ultra'
    && codexCapabilities.status !== 'ready' && !codexCapabilities.effortsByModel.get(selectedModel)?.includes('ultra'))
    || claudeCapabilitiesPending;
  // Pending capabilities pause the queue. A refresh must not retry an
  // unrelated refusal (e.g. a missing SDK or a refused bridge handoff).
  const queueRetryKey = useMemo(() => ({}), [currentProvider, selectedModel,
    reasoningEffort, sdkStatusLoading, currentSdkInstalled, codexApprovalPreset, codexSandboxSelection]);

  const handoff = usePendingTurn(options);
  const executeMessage = useExecuteMessage(options, handoff);
  const handleSubmit = useMessageSubmit(options, executeMessage, handoff);
  const steerMessage = useSteerMessage(options);

  const interruptSession = useCallback(() => {
    if (window.__ccguiPageState) {
      // A successful postMessage only means the host received the request.
      return window.__ccguiRequest?.(currentProvider === 'codex' ? 'codex_abort_turn:' : 'interrupt_session:').catch(() => false) ?? Promise.resolve(false);
    }
    if (!sendBridgeEvent('interrupt_session')) {
      notifyBridgeUnavailable({ addToast, t });
      return false;
    }
    // Keep the queue gated until onStreamEnd/showLoading(false). An active
    // native Codex turn has its own gate released by operationDone.
    if (codexTurnActive && !codexCompactionPending) {
      setLoading(false);
      setLoadingStartTime(null);
      setStreamingActive(false);
      isStreamingRef.current = false;
    }
    return true;
  }, [addToast, t, currentProvider, codexTurnActive, codexCompactionPending, setLoading, setLoadingStartTime, setStreamingActive, isStreamingRef]);

  return {
    handleSubmit,
    executeMessage,
    steerMessage,
    interruptSession,
    reasoningCapabilitiesUnconfirmed,
    queueRetryKey,
  };
}
