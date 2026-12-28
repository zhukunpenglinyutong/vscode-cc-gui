import { expandQuoteTokens } from '../components/ChatInputBox/utils/quoteRegistry';
import { receivedHandoffs } from '../../../vscode-webview/queueRecovery';
import { carriesDraft, savePageState } from '../../../vscode-webview/pageState';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { TFunction } from 'i18next';
import { restoreQueuedCodexSkills } from '../components/ChatInputBox/providers/dollarCommandProvider';
import type { UIStateContextValue } from '../contexts/UIStateContext';
import {
  useMessageQueue, takeQueuedMessageForEdit,
  type UseMessageQueueReturn, type UseMessageSenderOptions, type useMessageSender,
} from '../hooks';
import { useCodexQuestionResponses } from '../hooks/useCodexQuestionResponses';
import {
  getSessionTransitionPending, isTabRecoveryPending, subscribeSessionTransition,
} from '../utils/sessionTransitionState';
import type { ChatControllerModelSlice, ControllerState, SteerRefs } from './controllerOptions';
import { useChatSubmit, type TransitionQueueRefs } from './useChatSubmit';

type Sender = ReturnType<typeof useMessageSender>;

interface ChatQueueOptions extends SteerRefs, TransitionQueueRefs {
  t: TFunction;
  model: ChatControllerModelSlice;
  ui: Pick<UIStateContextValue, 'addToast' | 'setDraftInput' | 'setCurrentView'>;
  currentSessionId: string | null;
  chatInputRef: UseMessageSenderOptions['chatInputRef'];
  sender: Sender;
  forceCreateNewSession: () => void;
  loading: boolean;
  claudeFollowUpActive: boolean;
  messages: ControllerState['messageState']['messages'];
  turnActive: boolean;
  steerCapabilities: { steer: boolean };
}

// Hand the queue and sender APIs to the callback layer through its refs
// (registerWindowCallbacks runs once, before these hooks exist).
function bindSteerActions(
  { steerQueueRef, steerSenderRef, sender }: ChatQueueOptions,
  queue: UseMessageQueueReturn,
) {
  steerQueueRef.current = {
    peekQueuedMessage: queue.peekQueuedMessage,
    markSteering: queue.markSteering,
    markSteeredUnconfirmed: queue.markSteeredUnconfirmed,
    markSteeredFailed: queue.markSteeredFailed,
    markSteeredRejected: queue.markSteeredRejected,
    removeSteeredRow: queue.removeSteeredRow,
    restore: queue.restore,
    isSteering: queue.isSteering,
  };
  steerSenderRef.current = { steerMessage: sender.steerMessage };
}

function useTurnGate({ model, currentSessionId, chatInputRef, turnActive }: ChatQueueOptions) {
  const { currentProvider } = model;
  // An idle delta can precede the stop receipt. Do not let another row overtake
  // a pending Send Now action in that gap.
  const [waitingForStop, setWaitingForStop] = useState(false);
  const [hostTurnActive, setHostTurnActive] = useState(false);
  const turnBlocksSend = waitingForStop || hostTurnActive || turnActive;
  const interruptPending = useRef<boolean | Promise<boolean>>(false);
  useEffect(() => {
    if (!turnBlocksSend && interruptPending.current === true) interruptPending.current = false;
  }, [turnBlocksSend]);
  useEffect(() => {
    if (!window.__ccguiPageState) interruptPending.current = false;
  }, [currentProvider, currentSessionId]);
  useEffect(() => {
    if (!window.__ccguiPageState) return;
    // A first session id can arrive while this same turn is stopping.
    // VS Code signals actual session replacement with ccgui-binding.
    const reset = () => {
      interruptPending.current = false;
      setWaitingForStop(false);
      setHostTurnActive(false);
    };
    const onBinding = (event: Event) => {
      reset();
      const input = chatInputRef.current;
      if (input && carriesDraft(event)) {
        // Leave queued sends, approvals and queue edit IDs on the old binding.
        savePageState({ draft: expandQuoteTokens(input.getValue()), attachments: input.getAttachments() });
      }
    };
    const onTurn = (event: Event) => {
      // An idle notification is not an acknowledgement. Only a replacement
      // turn or binding invalidates an in-flight stop.
      const detail: unknown = event instanceof CustomEvent ? event.detail : null;
      if (!detail || typeof detail !== 'object' || !('turnId' in detail)) return;
      if (detail.turnId === undefined) setHostTurnActive(false);
      else if (typeof detail.turnId === 'string' && detail.turnId) {
        reset();
        setHostTurnActive(true);
      }
    };
    window.addEventListener('ccgui-turn', onTurn);
    window.addEventListener('ccgui-binding', onBinding);
    return () => {
      interruptPending.current = false;
      window.removeEventListener('ccgui-turn', onTurn);
      window.removeEventListener('ccgui-binding', onBinding);
    };
  }, [chatInputRef]);

  return { interruptPending, setWaitingForStop, turnBlocksSend };
}

function useSendQueuedMessage(
  { sender, t, ui: { addToast } }: ChatQueueOptions,
  { peekQueuedMessage, prioritizeForSend, pause, recovery: queueRecovery }: UseMessageQueueReturn,
  { interruptPending, setWaitingForStop, turnBlocksSend }: ReturnType<typeof useTurnGate>,
) {
  const { interruptSession: requestInterrupt } = sender;
  const stopTurn = useCallback((row?: ReturnType<typeof peekQueuedMessage>) => {
    if (interruptPending.current) return;
    const result = requestInterrupt();
    if (typeof result === 'boolean') {
      if (result && row) {
        interruptPending.current = true;
        prioritizeForSend(row.id);
      }
      return;
    }
    interruptPending.current = result;
    setWaitingForStop(true);
    void result.then(accepted => {
      if (interruptPending.current !== result) return;
      interruptPending.current = accepted;
      setWaitingForStop(false);
      if (!accepted) {
        if (row) pause(row);
        addToast(t('chat.interruptUnconfirmed', {
          defaultValue: 'Stop was not confirmed. Check the current turn before trying again.',
        }), 'error');
        return;
      }
      if (row && !getSessionTransitionPending() && peekQueuedMessage(row.id) === row) prioritizeForSend(row.id);
    });
  }, [requestInterrupt, peekQueuedMessage, prioritizeForSend, pause, addToast, t, interruptPending, setWaitingForStop]);

  const interruptSession = useCallback(() => stopTurn(), [stopTurn]);
  const handleSendQueuedMessage = useCallback((id: string) => {
    const item = peekQueuedMessage(id);
    // Only a waiting row may stop the turn: a steering or settled row is already in it.
    if (getSessionTransitionPending() || queueRecovery.paused || queueRecovery.busy || !item || item.dispatching
        || (item.status !== undefined && item.status !== 'queued')) return;
    if (turnBlocksSend && interruptPending.current !== true) stopTurn(item);
    else prioritizeForSend(id);
  }, [peekQueuedMessage, prioritizeForSend, turnBlocksSend, stopTurn, interruptPending, queueRecovery.paused, queueRecovery.busy]);

  return { interruptSession, sendQueuedMessage: handleSendQueuedMessage };
}

function useEditQueuedMessage(
  { t, ui, chatInputRef, model }: ChatQueueOptions,
  { peekQueuedMessage, dequeueForEdit: dequeueQueuedMessageForEdit, queue: messageQueue }: UseMessageQueueReturn,
) {
  const { currentProvider } = model;
  const { addToast, setDraftInput } = ui;
  // The edit flow has to look at a queued message before it removes it.
  const queuedEditSource = useMemo(
    () => ({ peek: peekQueuedMessage, take: dequeueQueuedMessageForEdit }),
    [peekQueuedMessage, dequeueQueuedMessageForEdit],
  );

  /**
   * Edit a queued message: dequeue it and restore its content and attachments
   * into the input draft as if it had never been sent. An unsent draft that is
   * still in the input is never overwritten — the queued message is appended
   * after it and its attachments are merged in, with a toast explaining the
   * merge. Nothing is removed while the restore could still fail.
   */
  return useCallback((id: string) => {
    const item = peekQueuedMessage(id);
    if (!item || (item.status && item.status !== 'queued') || getSessionTransitionPending()) return;
    const outcome = takeQueuedMessageForEdit(chatInputRef.current, queuedEditSource, id,
      currentProvider === 'codex' ? restoreQueuedCodexSkills : undefined);
    if (outcome.status === 'skills-blocked') {
      addToast(t('chat.queue.skillEditBlocked'), 'warning');
      return;
    }
    if (outcome.status === 'attachments-blocked') {
      // The message keeps its place: restoring it here would drop its files.
      addToast(t('chat.queue.editBlockedAttachments'), 'warning');
      return;
    }
    if (outcome.status === 'images-pending') {
      // Same wait as submit: writing the draft now would cancel the paste.
      addToast(t('chat.pasteImagePreparing'), 'info');
      return;
    }
    if (outcome.status !== 'restored') return;
    const restored = outcome.write;
    setDraftInput(restored.content);
    if (window.__ccguiPageState) savePageState({
      queueEdit: { id, queuedAt: item.queuedAt, index: messageQueue.indexOf(item) },
      attachments: restored.attachments,
    });
    if (restored.merged) {
      addToast(t('chat.queue.mergedIntoDraft'), 'info');
    }
  }, [peekQueuedMessage, messageQueue, queuedEditSource, chatInputRef, addToast, setDraftInput, t, currentProvider]);
}

export function useChatQueue(options: ChatQueueOptions) {
  const {
    t, model, ui, sender, currentSessionId, loading, messages, claudeFollowUpActive,
    steerTurnRef, steerCallbacksRef, steerCapabilities,
    forceCreateNewSession, clearMessageQueueRef, queuedTransitionTokens,
  } = options;
  const { currentProvider } = model;
  const { addToast } = ui;
  const { handleSubmit: hookHandleSubmit, reasoningCapabilitiesUnconfirmed, queueRetryKey } = sender;
  const sessionTransitionPending = useSyncExternalStore(subscribeSessionTransition, getSessionTransitionPending)
    || isTabRecoveryPending(model.tabRecoveryApplied);
  const gate = useTurnGate(options);
  const { turnBlocksSend } = gate;
  const queue = useMessageQueue({
    // Grace while a steer is still waiting for its receipt: the next queued row
    // must not dispatch into the turn that steer belongs to. Only `steering`
    // counts — `steered` / `steered-failed` are settled (design §3.1).
    // The value is read per render; every attempt transition commits queue
    // state, which re-renders this component.
    isLoading: turnBlocksSend || reasoningCapabilitiesUnconfirmed || sessionTransitionPending
      || (steerCallbacksRef.current?.hasUnsettledSteers() ?? false),
    onExecute: hookHandleSubmit,
    retryKey: queueRetryKey,
    recoveryScope: window.__ccguiPageState && !currentSessionId ? undefined : {
      provider: currentProvider,
      sessionId: currentSessionId,
      transitioning: sessionTransitionPending,
    },
  });
  const { recovery: queueRecovery, queue: messageQueue, dequeue: dequeueMessage } = queue;
  useEffect(() => {
    if (!window.__ccguiPageState || !messageQueue.some(row => row.manual)) return;
    for (const id of receivedHandoffs(messageQueue, messages)) dequeueMessage(id);
  }, [messageQueue, messages, dequeueMessage]);
  bindSteerActions(options, queue);

  // The steer action is only offered during a live turn the runtime can accept
  // it into (design §2.1: the daemon owns the capability, nothing is cached).
  const canSteer = !queueRecovery.paused && !queueRecovery.busy
    && (currentProvider === 'claude' || (currentProvider === 'codex' && !!steerTurnRef.current.runtimeSessionEpoch))
    && loading && !claudeFollowUpActive && !sessionTransitionPending && steerCapabilities.steer;
  const handleSteerFromQueue = useCallback(
    (id: string) => canSteer ? steerCallbacksRef.current?.handleSteerFromQueue(id) ?? 'blocked' : 'blocked',
    [canSteer, steerCallbacksRef],
  );
  const { interruptSession, sendQueuedMessage } = useSendQueuedMessage(options, queue, gate);
  const handleEditQueuedMessage = useEditQueuedMessage(options, queue);

  const onCodexAnswerUndelivered = useCallback(() => addToast(t('askUserQuestion.answerNotSent', {
    defaultValue: 'Your answer to the Codex question was not sent because another chat is open now. '
      + 'Return to that chat and send the answer again.',
  }), 'error'), [addToast, t]);
  useCodexQuestionResponses({
    provider: currentProvider,
    threadId: currentSessionId,
    enqueue: queue.enqueue,
    onUndelivered: onCodexAnswerUndelivered,
  });

  const handleSubmit = useChatSubmit({
    model, ui, sender, queue, chatInputRef: options.chatInputRef, turnBlocksSend, forceCreateNewSession,
    clearMessageQueueRef, queuedTransitionTokens,
  });

  return {
    turnBlocksSend,
    queueReceipts: { restore: queue.restoreRefused, settleSend: queue.settleSend },
    sessionTransitionPending,
    actions: {
      handleSubmit,
      interruptSession,
      messageQueue: queue.queue,
      queueRecovery,
      dequeueMessage: queue.dequeue,
      handleEditQueuedMessage,
      reorderMessageQueue: queue.reorder,
      requeueMessageQueue: queue.requeue,
      canSteer,
      handleSteerFromQueue,
      handleSendQueuedMessage: sessionTransitionPending || reasoningCapabilitiesUnconfirmed
        || queueRecovery.paused || queueRecovery.busy ? undefined : sendQueuedMessage,
    },
  };
}
