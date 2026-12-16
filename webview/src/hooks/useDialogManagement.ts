import { useCallback, useEffect, useRef, useState } from 'react';
import type { TFunction } from 'i18next';
import type { PermissionRequest } from '../components/PermissionDialog';
import type { AskUserQuestionRequest } from '../components/AskUserQuestionDialog';
import type { PlanApprovalRequest } from '../components/PlanApprovalDialog';
import type { RewindRequest } from '../components/RewindDialog';
import type { ContextUsageData } from '../components/ContextUsageDialog';
import { requestChatEvent, sendBridgeEvent } from '../utils/bridge';
import type { DialogDecision } from './useDialogSubmission';
import { clearDialogDraft, type DialogDraftKind } from '../utils/dialogStateStorage';

const CLOSED_DIALOG_TOKEN_LIMIT = 256;

function rememberClosedDialog(tokens: Set<string>, token?: string): void {
  if (!token) return;
  tokens.add(token);
  if (tokens.size > CLOSED_DIALOG_TOKEN_LIMIT) {
    tokens.delete(tokens.values().next().value!);
  }
}

interface ForceCloseableRequest {
  dialogToken?: string;
}

// Replayed closes must target the exact request; reused IDs and deadlines cannot identify a generation.
function applyForceClose<T extends ForceCloseableRequest>(
  targetId: string | null,
  dialogToken: string | undefined,
  kind: DialogDraftKind,
  closedTokens: Set<string>,
  currentRef: { current: T | null },
  pendingRef: { current: T[] },
  getId: (item: T) => string,
  closeActive: () => void,
): void {
  if (window.__ccguiRequest && (!targetId || !dialogToken)) return;
  rememberClosedDialog(closedTokens, dialogToken);
  if (targetId !== null && dialogToken) clearDialogDraft(kind, targetId, dialogToken);
  const matches = (item: T) => targetId === null
    || (getId(item) === targetId && (!dialogToken || item.dialogToken === dialogToken));
  const discard = (item: T) => {
    rememberClosedDialog(closedTokens, item.dialogToken);
    if (targetId === null || !dialogToken) clearDialogDraft(kind, getId(item), item.dialogToken);
  };
  pendingRef.current = pendingRef.current.filter((item) => {
    if (!matches(item)) return true;
    discard(item);
    return false;
  });
  if (currentRef.current && matches(currentRef.current)) {
    discard(currentRef.current);
    closeActive();
  }
}

interface UseDialogManagementOptions {
  t: TFunction;
}

interface UseDialogManagementReturn {
  hasPendingDialog: (now: number) => boolean;
  // Permission dialog
  permissionDialogOpen: boolean;
  currentPermissionRequest: PermissionRequest | null;
  openPermissionDialog: (request: PermissionRequest) => void;
  forceClosePermissionDialog: (channelId?: string | null, dialogToken?: string) => void;
  handlePermissionApprove: (channelId: string) => DialogDecision;
  handlePermissionApproveAlways: (channelId: string) => DialogDecision;
  handlePermissionSkip: (channelId: string) => DialogDecision;

  // AskUserQuestion dialog
  askUserQuestionDialogOpen: boolean;
  currentAskUserQuestionRequest: AskUserQuestionRequest | null;
  openAskUserQuestionDialog: (request: AskUserQuestionRequest) => void;
  forceCloseAskUserQuestionDialog: (requestId?: string | null, dialogToken?: string) => void;
  handleAskUserQuestionSubmit: (requestId: string, answers: Record<string, string | string[]>) => DialogDecision;
  handleAskUserQuestionCancel: (requestId: string) => DialogDecision;

  // PlanApproval dialog
  planApprovalDialogOpen: boolean;
  currentPlanApprovalRequest: PlanApprovalRequest | null;
  openPlanApprovalDialog: (request: PlanApprovalRequest) => void;
  forceClosePlanApprovalDialog: (requestId?: string | null, dialogToken?: string) => void;
  handlePlanApprovalApprove: (requestId: string, targetMode: string) => DialogDecision;
  handlePlanApprovalReject: (requestId: string) => DialogDecision;

  // Rewind dialog
  rewindDialogOpen: boolean;
  setRewindDialogOpen: (open: boolean) => void;
  currentRewindRequest: RewindRequest | null;
  setCurrentRewindRequest: (request: RewindRequest | null) => void;
  isRewinding: boolean;
  setIsRewinding: (loading: boolean) => void;

  // Rewind select dialog
  rewindSelectDialogOpen: boolean;
  setRewindSelectDialogOpen: (open: boolean) => void;

  // Context usage dialog
  contextUsageDialogOpen: boolean;
  contextUsageIsLoading: boolean;
  contextUsageData: ContextUsageData | null;
  openContextUsageDialog: (requestId?: string | null, loading?: boolean) => void;
  updateContextUsageData: (requestId: string | null | undefined, data: ContextUsageData) => boolean;
  closeContextUsageDialog: (requestId?: string | null) => boolean;
}

/**
 * Hook for managing dialog states (permission, ask user question, rewind)
 */
export function useDialogManagement({ t }: UseDialogManagementOptions): UseDialogManagementReturn {
  // Permission dialog state
  const [permissionDialogOpen, setPermissionDialogOpen] = useState(false);
  const [currentPermissionRequest, setCurrentPermissionRequest] = useState<PermissionRequest | null>(null);
  const currentPermissionRequestRef = useRef<PermissionRequest | null>(null);
  const pendingPermissionRequestsRef = useRef<PermissionRequest[]>([]);
  const closedPermissionTokensRef = useRef(new Set<string>());

  // AskUserQuestion dialog state
  const [askUserQuestionDialogOpen, setAskUserQuestionDialogOpen] = useState(false);
  const [currentAskUserQuestionRequest, setCurrentAskUserQuestionRequest] = useState<AskUserQuestionRequest | null>(null);
  const currentAskUserQuestionRequestRef = useRef<AskUserQuestionRequest | null>(null);
  const pendingAskUserQuestionRequestsRef = useRef<AskUserQuestionRequest[]>([]);
  const closedAskUserQuestionTokensRef = useRef(new Set<string>());

  // PlanApproval dialog state
  const [planApprovalDialogOpen, setPlanApprovalDialogOpen] = useState(false);
  const [currentPlanApprovalRequest, setCurrentPlanApprovalRequest] = useState<PlanApprovalRequest | null>(null);
  const currentPlanApprovalRequestRef = useRef<PlanApprovalRequest | null>(null);
  const pendingPlanApprovalRequestsRef = useRef<PlanApprovalRequest[]>([]);
  const closedPlanApprovalTokensRef = useRef(new Set<string>());

  // Window callbacks are registered once, so consult the current requests
  // even when another modal temporarily covers the pending dialog.
  const hasPendingDialog = useCallback((now: number) => [
    currentPermissionRequestRef.current,
    currentAskUserQuestionRequestRef.current,
    currentPlanApprovalRequestRef.current,
    ...pendingPermissionRequestsRef.current,
    ...pendingAskUserQuestionRequestsRef.current,
    ...pendingPlanApprovalRequestsRef.current,
  ].some(request => typeof request?.deadlineMs === 'number'
    && Number.isFinite(request.deadlineMs) && request.deadlineMs > now), []);

  // Rewind dialog state
  const [rewindDialogOpen, setRewindDialogOpen] = useState(false);
  const [currentRewindRequest, setCurrentRewindRequest] = useState<RewindRequest | null>(null);
  const [isRewinding, setIsRewinding] = useState(false);

  // Rewind select dialog state
  const [rewindSelectDialogOpen, setRewindSelectDialogOpen] = useState(false);

  // Context usage dialog state
  const [contextUsageDialogOpen, setContextUsageDialogOpen] = useState(false);
  const [contextUsageIsLoading, setContextUsageIsLoading] = useState(false);
  const [contextUsageData, setContextUsageData] = useState<ContextUsageData | null>(null);
  const contextUsageRequestIdRef = useRef<string | null>(null);

  // Open permission dialog
  const openPermissionDialog = useCallback((request: PermissionRequest) => {
    if (request.dialogToken && closedPermissionTokensRef.current.has(request.dialogToken)) {
      return;
    }
    // If a permission dialog is currently open, enqueue the new request instead of overriding.
    // This avoids losing follow-up requests when the user denies the current one.
    if (currentPermissionRequestRef.current) {
      const currentId = currentPermissionRequestRef.current?.channelId;
      const alreadyQueued = pendingPermissionRequestsRef.current.some(
        (item) => item.channelId === request.channelId && item.dialogToken === request.dialogToken
      );
      if ((request.channelId !== currentId || request.dialogToken !== currentPermissionRequestRef.current?.dialogToken) && !alreadyQueued) {
        pendingPermissionRequestsRef.current.push(request);
      }
      return;
    }

    currentPermissionRequestRef.current = request;
    setCurrentPermissionRequest(request);
    setPermissionDialogOpen(true);
  }, []);

  // Open ask user question dialog
  const openAskUserQuestionDialog = useCallback((request: AskUserQuestionRequest) => {
    if (request.dialogToken && closedAskUserQuestionTokensRef.current.has(request.dialogToken)) {
      return;
    }
    // If an ask user question dialog is currently open, enqueue the new request instead of overriding.
    // This avoids losing follow-up requests when multiple questions arrive in quick succession.
    if (currentAskUserQuestionRequestRef.current) {
      const currentId = currentAskUserQuestionRequestRef.current?.requestId;
      const alreadyQueued = pendingAskUserQuestionRequestsRef.current.some(
        (item) => item.requestId === request.requestId && item.dialogToken === request.dialogToken
      );
      if ((request.requestId !== currentId || request.dialogToken !== currentAskUserQuestionRequestRef.current?.dialogToken) && !alreadyQueued) {
        pendingAskUserQuestionRequestsRef.current.push(request);
      }
      return;
    }

    currentAskUserQuestionRequestRef.current = request;
    setCurrentAskUserQuestionRequest(request);
    setAskUserQuestionDialogOpen(true);
  }, []);

  // Open plan approval dialog
  const openPlanApprovalDialog = useCallback((request: PlanApprovalRequest) => {
    if (request.dialogToken && closedPlanApprovalTokensRef.current.has(request.dialogToken)) {
      return;
    }
    // If a plan approval dialog is currently open, enqueue the new request instead of overriding.
    // This avoids losing follow-up requests when multiple plan approval requests arrive in quick succession.
    if (currentPlanApprovalRequestRef.current) {
      const currentId = currentPlanApprovalRequestRef.current?.requestId;
      const alreadyQueued = pendingPlanApprovalRequestsRef.current.some(
        (item) => item.requestId === request.requestId && item.dialogToken === request.dialogToken
      );
      if ((request.requestId !== currentId || request.dialogToken !== currentPlanApprovalRequestRef.current?.dialogToken) && !alreadyQueued) {
        pendingPlanApprovalRequestsRef.current.push(request);
      }
      return;
    }

    currentPlanApprovalRequestRef.current = request;
    setCurrentPlanApprovalRequest(request);
    setPlanApprovalDialogOpen(true);
  }, []);

  // Process pending permission requests queue
  useEffect(() => {
    if (permissionDialogOpen) return;
    if (currentPermissionRequest) return;
    const next = pendingPermissionRequestsRef.current.shift();
    if (next) {
      openPermissionDialog(next);
    }
  }, [permissionDialogOpen, currentPermissionRequest, openPermissionDialog]);

  // Process pending ask user question requests queue
  useEffect(() => {
    if (askUserQuestionDialogOpen) return;
    if (currentAskUserQuestionRequest) return;
    const next = pendingAskUserQuestionRequestsRef.current.shift();
    if (next) {
      openAskUserQuestionDialog(next);
    }
  }, [askUserQuestionDialogOpen, currentAskUserQuestionRequest, openAskUserQuestionDialog]);

  // Process pending plan approval requests queue
  useEffect(() => {
    if (planApprovalDialogOpen) return;
    if (currentPlanApprovalRequest) return;
    const next = pendingPlanApprovalRequestsRef.current.shift();
    if (next) {
      openPlanApprovalDialog(next);
    }
  }, [planApprovalDialogOpen, currentPlanApprovalRequest, openPlanApprovalDialog]);

  // Force-close dialogs (e.g. when backend cancels / times out a request).
  // The backend already resolved this request; closing its dialog must not send another rejection.
  const forceClosePermissionDialog = useCallback((channelId?: string | null, dialogToken?: string) => {
    applyForceClose(
      channelId && channelId.length > 0 ? channelId : null,
      dialogToken,
      'permission',
      closedPermissionTokensRef.current,
      currentPermissionRequestRef,
      pendingPermissionRequestsRef,
      (item) => item.channelId,
      () => {
        currentPermissionRequestRef.current = null;
        setPermissionDialogOpen(false);
        setCurrentPermissionRequest(null);
      },
    );
  }, []);

  const forceCloseAskUserQuestionDialog = useCallback((requestId?: string | null, dialogToken?: string) => {
    applyForceClose(
      requestId && requestId.length > 0 ? requestId : null,
      dialogToken,
      'askUserQuestion',
      closedAskUserQuestionTokensRef.current,
      currentAskUserQuestionRequestRef,
      pendingAskUserQuestionRequestsRef,
      (item) => item.requestId,
      () => {
        currentAskUserQuestionRequestRef.current = null;
        setAskUserQuestionDialogOpen(false);
        setCurrentAskUserQuestionRequest(null);
      },
    );
  }, []);

  const forceClosePlanApprovalDialog = useCallback((requestId?: string | null, dialogToken?: string) => {
    applyForceClose(
      requestId && requestId.length > 0 ? requestId : null,
      dialogToken,
      'planApproval',
      closedPlanApprovalTokensRef.current,
      currentPlanApprovalRequestRef,
      pendingPlanApprovalRequestsRef,
      (item) => item.requestId,
      () => {
        currentPlanApprovalRequestRef.current = null;
        setPlanApprovalDialogOpen(false);
        setCurrentPlanApprovalRequest(null);
      },
    );
  }, []);

  const pendingDecisions = useRef(new WeakSet<object>());
  const sendDecision = useCallback((
    request: { dialogToken?: string; deadlineMs?: number }, event: string, payload: object, closeLegacy: () => void,
  ): DialogDecision => {
    if (!window.__ccguiRequest) {
      sendBridgeEvent(event, JSON.stringify(payload));
      closeLegacy();
      return;
    }
    const pending = pendingDecisions.current;
    if (!request.dialogToken || !request.deadlineMs || request.deadlineMs <= Date.now() || pending.has(request)) return;
    pending.add(request);
    return requestChatEvent(event, payload).then(accepted => {
      // The host closes successful decisions by exact token. Refusal allows only manual retry.
      if (!accepted) pending.delete(request);
      return accepted;
    });
  }, []);

  // Capture the dialog that produced each callback. A stale timer or click must
  // never borrow a newer token, even when the channel reuses a request ID.
  const decidePermission = useCallback((channelId: string, allow: boolean, remember: boolean) => {
    if (!currentPermissionRequest || currentPermissionRequest.channelId !== channelId
      || currentPermissionRequestRef.current !== currentPermissionRequest) return;
    const { dialogToken } = currentPermissionRequest;
    return sendDecision(currentPermissionRequest, 'permission_decision', {
      channelId, dialogToken, allow, remember, rejectMessage: allow ? null : t('permission.userDenied'),
    }, () => forceClosePermissionDialog(channelId, dialogToken));
  }, [currentPermissionRequest, forceClosePermissionDialog, sendDecision, t]);

  const handlePermissionApprove = useCallback((id: string) => decidePermission(id, true, false), [decidePermission]);
  const handlePermissionApproveAlways = useCallback((id: string) => decidePermission(id, true, true), [decidePermission]);
  const handlePermissionSkip = useCallback((id: string) => decidePermission(id, false, false), [decidePermission]);

  const handleAskUserQuestionSubmit = useCallback((requestId: string, answers: Record<string, string | string[]>) => {
    if (!currentAskUserQuestionRequest || currentAskUserQuestionRequest.requestId !== requestId
      || currentAskUserQuestionRequestRef.current !== currentAskUserQuestionRequest) return;
    const { dialogToken } = currentAskUserQuestionRequest;
    return sendDecision(currentAskUserQuestionRequest, 'ask_user_question_response',
      { requestId, dialogToken, answers }, () => forceCloseAskUserQuestionDialog(requestId, dialogToken));
  }, [currentAskUserQuestionRequest, forceCloseAskUserQuestionDialog, sendDecision]);

  const handleAskUserQuestionCancel = useCallback((id: string) => {
    return handleAskUserQuestionSubmit(id, {});
  }, [handleAskUserQuestionSubmit]);

  const decidePlan = useCallback((requestId: string, approved: boolean, targetMode: string) => {
    if (!currentPlanApprovalRequest || currentPlanApprovalRequest.requestId !== requestId
      || currentPlanApprovalRequestRef.current !== currentPlanApprovalRequest) return;
    const { dialogToken } = currentPlanApprovalRequest;
    return sendDecision(currentPlanApprovalRequest, 'plan_approval_response',
      { requestId, dialogToken, approved, targetMode }, () => forceClosePlanApprovalDialog(requestId, dialogToken));
  }, [currentPlanApprovalRequest, forceClosePlanApprovalDialog, sendDecision]);

  const handlePlanApprovalApprove = useCallback((id: string, mode: string) => decidePlan(id, true, mode), [decidePlan]);
  const handlePlanApprovalReject = useCallback((id: string) => decidePlan(id, false, 'default'), [decidePlan]);

  // Context usage dialog handlers
  const isCurrentContextUsageRequest = useCallback((requestId?: string | null) => {
    if (requestId == null || requestId === '') {
      return true;
    }
    return contextUsageRequestIdRef.current === requestId;
  }, []);

  const openContextUsageDialog = useCallback((requestId?: string | null, loading = true) => {
    contextUsageRequestIdRef.current = requestId ?? null;
    setContextUsageData(null);
    setContextUsageIsLoading(loading);
    setContextUsageDialogOpen(true);
  }, []);

  const updateContextUsageData = useCallback((requestId: string | null | undefined, data: ContextUsageData) => {
    if (!isCurrentContextUsageRequest(requestId)) {
      return false;
    }
    setContextUsageIsLoading(false);
    setContextUsageData(data);
    return true;
  }, [isCurrentContextUsageRequest]);

  const closeContextUsageDialog = useCallback((requestId?: string | null) => {
    if (!isCurrentContextUsageRequest(requestId)) {
      return false;
    }
    contextUsageRequestIdRef.current = null;
    setContextUsageDialogOpen(false);
    setContextUsageIsLoading(false);
    setContextUsageData(null);
    return true;
  }, [isCurrentContextUsageRequest]);

  return {
    hasPendingDialog,
    // Permission dialog
    permissionDialogOpen,
    currentPermissionRequest,
    openPermissionDialog,
    forceClosePermissionDialog,
    handlePermissionApprove,
    handlePermissionApproveAlways,
    handlePermissionSkip,

    // AskUserQuestion dialog
    askUserQuestionDialogOpen,
    currentAskUserQuestionRequest,
    openAskUserQuestionDialog,
    forceCloseAskUserQuestionDialog,
    handleAskUserQuestionSubmit,
    handleAskUserQuestionCancel,

    // PlanApproval dialog
    planApprovalDialogOpen,
    currentPlanApprovalRequest,
    openPlanApprovalDialog,
    forceClosePlanApprovalDialog,
    handlePlanApprovalApprove,
    handlePlanApprovalReject,

    // Rewind dialog
    rewindDialogOpen,
    setRewindDialogOpen,
    currentRewindRequest,
    setCurrentRewindRequest,
    isRewinding,
    setIsRewinding,

    // Rewind select dialog
    rewindSelectDialogOpen,
    setRewindSelectDialogOpen,

    // Context usage dialog
    contextUsageDialogOpen,
    contextUsageIsLoading,
    contextUsageData,
    openContextUsageDialog,
    updateContextUsageData,
    closeContextUsageDialog,
  };
}
