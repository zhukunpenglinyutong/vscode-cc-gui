import { requestEarlier } from './historyPages';
import { Providers, attachment, sent } from './testPage';
import { renderHook, act } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import i18n from '../webview/src/i18n/config';
import { useAppChatController } from '../webview/src/useAppChatController';
import { useModelProviderState } from '../webview/src/hooks/useModelProviderState';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import { useSession } from '../webview/src/contexts/SessionContext';
import { useMessages } from '../webview/src/contexts/MessagesContext';
import { useDialogs } from '../webview/src/contexts/DialogContext';

function mount() {
  return renderHook(() => {
    const { t } = useTranslation();
    const model = useModelProviderState({ t, addToast: vi.fn() });
    const controller = useAppChatController({
      model: { ...model, selectedModel: 'claude-opus-5', currentSdkInstalled: true, sdkStatusLoading: false },
      applyHistoryModel: vi.fn(), setPermissionDialogTimeoutSeconds: vi.fn(),
    });
    return { controller, dialogs: useDialogs(), messages: useMessages(), session: useSession(), ui: useUIState() };
  }, { wrapper: Providers });
}

it('waits for send acknowledgement, preserves rejected attachments through reload and never auto-resends', async () => {
  const page = mount();
  await act(async () => {});
  sent.mockResolvedValueOnce(false);
  await act(async () => page.result.current.controller.handleSubmit('retry', [attachment]));
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0][0]).toContain('send_message_with_attachments:');
  expect(page.result.current.messages.messages).toHaveLength(0);
  expect(page.result.current.messages.loading).toBe(false);
  expect(page.result.current.controller.messageQueue).toMatchObject([{ content: 'retry', attachments: [attachment] }]);
  page.unmount();
  const reload = mount();
  await act(async () => {});
  expect(reload.result.current.controller.messageQueue).toHaveLength(1);
  expect(sent).toHaveBeenCalledTimes(1);
  const first = reload.result.current.controller.messageQueue[0];
  await act(async () => reload.result.current.controller.handleSendQueuedMessage?.(first.id));
  expect(sent).toHaveBeenCalledTimes(2);
  expect(reload.result.current.controller.messageQueue).toHaveLength(0);
});

it.each([
  ['claude_skill_changed', 'chat.claudeSkillChanged'],
  ['codex_other_writer', 'chat.codexThreadInUse'],
  ['codex_busy', 'chat.codexThreadBusy'],
  ['codex_archived', 'chat.codexThreadArchived'],
  ['history_not_ready', 'chat.historyNotReady'],
  ['codex_cli_unavailable', null],
  ['codex_unconfirmed', null],
  ['send_cancelled', null],
  ['rejected', 'chat.bridgeUnavailable'],
  [undefined, 'chat.bridgeUnavailable'],
] as const)('keeps a rejected continuation for manual retry and shows only the matching error (%s)', async (code, key) => {
  window.__INITIAL_TAB_PROVIDER__ = code === 'claude_skill_changed' ? 'claude' : 'codex';
  const content = code === 'claude_skill_changed' ? '/demo' : '继续';
  const request = vi.fn().mockResolvedValue({ success: false, code });
  window.__ccguiRequestResult = request;
  try {
    const page = mount();
    await act(async () => {});
    await act(async () => page.result.current.controller.handleSubmit(content, [attachment]));
    expect(request).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('send_message_with_attachments:'));
    expect(page.result.current.messages.messages).toHaveLength(0);
    expect(page.result.current.messages.loading).toBe(false);
    expect(page.result.current.controller.messageQueue).toMatchObject([{ manual: true, content, attachments: [attachment] }]);
    if (key === null) expect(page.result.current.ui.toasts).toHaveLength(0);
    else expect(page.result.current.ui.toasts).toMatchObject([{ type: 'error', message: i18n.t(key) }]);
  } finally {
    delete window.__ccguiRequestResult;
  }
});

it('keeps the original question until the matching close and de-duplicates decisions', async () => {
  const page = mount();
  await act(async () => {});
  act(() => window.showAskUserQuestionDialog?.(JSON.stringify({
    requestId: 'q', dialogToken: 'token', deadlineMs: Date.now() + 50000,
    questions: [{ question: 'color', options: [{label: 'blue'}] }],
  })));
  const answer = () => page.result.current.dialogs.handleAskUserQuestionSubmit('q', { color: 'blue' });
  await act(async () => { answer(); answer(); });
  expect(sent).toHaveBeenCalledTimes(1);
  expect(page.result.current.dialogs.askUserQuestionDialogOpen).toBe(true);
  act(() => window.forceCloseAskUserQuestionDialog?.('q', 'old'));
  expect(page.result.current.dialogs.askUserQuestionDialogOpen).toBe(true);
  act(() => window.forceCloseAskUserQuestionDialog?.('q', 'token'));
  expect(page.result.current.dialogs.askUserQuestionDialogOpen).toBe(false);
});

it('awaits the capability probe, replays a rejected insertion and never runs it at turn end', async () => {
  const bridge = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const page = mount();
  await act(async () => {});
  act(() => {
    window.setSessionId?.('session');
    page.result.current.messages.setLoading(true);
    window.onStreamStart?.();
  });
  expect(page.result.current.controller.canSteer).toBe(false);
  expect(bridge.mock.calls.some(([line]) => line.startsWith('steerCapabilitiesRequest:'))).toBe(true);
  act(() => page.result.current.controller.handleSubmit('later', [attachment]));
  const row = page.result.current.controller.messageQueue[0];
  act(() => window.onSteerCapabilities?.(JSON.stringify({ steer: false })));
  expect(page.result.current.controller.handleSteerFromQueue(row.id)).toBe('blocked');
  act(() => window.onSteerCapabilities?.(JSON.stringify({ steer: true, sessionId: 'other' })));
  expect(page.result.current.controller.canSteer).toBe(false);
  act(() => window.onSteerCapabilities?.(JSON.stringify({ steer: true, sessionId: 'session' })));
  expect(page.result.current.controller.canSteer).toBe(true);
  act(() => { window.dispatchEvent(new CustomEvent('ccgui-turn', { detail: { turnId: 'new' } })); });
  expect(page.result.current.controller.canSteer).toBe(false);
  act(() => window.onSteerCapabilities?.(JSON.stringify({ steer: true, sessionId: 'session' })));
  act(() => { page.result.current.controller.handleSteerFromQueue(row.id); });
  expect(bridge.mock.calls.filter(([line]) => line.startsWith('steer_message:'))).toHaveLength(1);
  const steerId = page.result.current.controller.messageQueue[0].steerId;
  expect(steerId).toBeTruthy();
  page.unmount();
  const reload = mount();
  await act(async () => {});
  expect(reload.result.current.controller.messageQueue[0].status).toBe('steering');
  act(() => window.onSteerReceipt?.(JSON.stringify({ status: 'rejected', sessionId: 'other', steerId })));
  expect(reload.result.current.controller.messageQueue[0].status).toBe('steering');
  act(() => window.onSteerReceipt?.(JSON.stringify({ status: 'rejected', sessionId: 'session', steerId })));
  act(() => window.onStreamEnd?.());
  expect(reload.result.current.controller.messageQueue).toMatchObject([{ manual: true, content: 'later', attachments: [attachment] }]);
  expect(sent).toHaveBeenCalledTimes(0);
});

it('does not turn a failed title change into a local or automatic title', async () => {
  const page = mount();
  await act(async () => {});
  act(() => {
    window.setSessionId?.('title-session');
    window.updateSessionTitle?.('title-session', 'Automatic');
  });
  sent.mockResolvedValueOnce(false);
  await act(async () => page.result.current.controller.updateHistoryTitle('title-session', 'Denied'));
  expect(page.result.current.session.customSessionTitle).toBeFalsy();
  expect(page.result.current.controller.sessionTitle).toBe('Automatic');
  await act(async () => page.result.current.controller.updateHistoryTitle('title-session', 'Explicit'));
  act(() => window.updateSessionTitle?.('title-session', 'Stale'));
  expect(page.result.current.controller.sessionTitle).toBe('Explicit');
  expect(sent).toHaveBeenLastCalledWith('update_title:' + JSON.stringify({
    sessionId: 'title-session', title: 'Explicit', provider: 'claude',
  }));
});

it('keeps a plan or permission open on refusal and ignores unrelated or expired requests', async () => {
  const page = mount();
  await act(async () => {});
  const deadlineMs = Date.now() + 90000;
  act(() => {
    window.showPermissionDialog?.(JSON.stringify({ channelId: 'p', dialogToken: 'P', deadlineMs, toolName: 'Read', inputs: {} }));
    window.showPlanApprovalDialog?.(JSON.stringify({ requestId: 'q', dialogToken: 'Q', deadlineMs, plan: 'prepare' }));
  });
  act(() => { page.result.current.dialogs.handlePermissionApprove('q'); });
  expect(sent).toHaveBeenCalledTimes(0);
  sent.mockResolvedValueOnce(false);
  await act(async () => { page.result.current.dialogs.handlePermissionApprove('p'); });
  expect(page.result.current.dialogs.permissionDialogOpen).toBe(true);
  await act(async () => { page.result.current.dialogs.handlePermissionSkip('p'); });
  await act(async () => { page.result.current.dialogs.handlePlanApprovalReject('q', 'clarify'); });
  expect(sent).toHaveBeenCalledTimes(3);
  expect(sent.mock.calls[2][0]).toContain('"message":"clarify"');
  act(() => window.forceClosePermissionDialog?.('p'));
  expect(page.result.current.dialogs.permissionDialogOpen).toBe(true);
  act(() => window.forceClosePermissionDialog?.('p', 'P'));
  expect(page.result.current.dialogs.permissionDialogOpen).toBe(false);
  expect(page.result.current.dialogs.planApprovalDialogOpen).toBe(true);
  act(() => window.forceClosePlanApprovalDialog?.('q', 'Q'));
  act(() => window.showPlanApprovalDialog?.(JSON.stringify({
    requestId: 'q', dialogToken: 'OLD', deadlineMs: Date.now() - 1, plan: 'expired',
  })));
  act(() => { page.result.current.dialogs.handlePlanApprovalApprove('q', 'default'); });
  expect(sent).toHaveBeenCalledTimes(3);
});

it('reconciles an unacknowledged handoff by client id on reload, never by matching text', async () => {
  const page = mount();
  await act(async () => {});
  let finish: ((value: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  act(() => page.result.current.controller.handleSubmit('same', [attachment]));
  page.unmount();
  const reload = mount();
  await act(async () => {});
  const row = reload.result.current.controller.messageQueue[0];
  expect(row).toMatchObject({ manual: true, content: 'same', attachments: [attachment] });
  act(() => reload.result.current.messages.setMessages([{ type: 'user', content: 'same', raw: { clientMessageId: 'other' } }]));
  expect(reload.result.current.controller.messageQueue).toHaveLength(1);
  act(() => reload.result.current.messages.setMessages([{ type: 'user', content: 'same', raw: { clientMessageId: row.id } }]));
  await act(async () => finish?.(false));
  expect(reload.result.current.controller.messageQueue).toHaveLength(0);
  expect(sent).toHaveBeenCalledTimes(1);
});

it('takes references from the queued message, never a subsequent draft', async () => {
  const page = mount();
  await act(async () => {});
  const file = { displayPath: 'first.ts', absolutePath: '/workspace/first.ts' };
  let tags = [file];
  page.result.current.controller.chatInputRef.current = {
    clear: vi.fn(), focus: vi.fn(), setValue: vi.fn(), getValue: () => '',
    getFileTags: () => tags, hasContent: () => true, getAttachments: () => [],
    setAttachments: () => true, canApplyAttachments: () => true, hasPendingImagePastes: () => false,
  };
  act(() => page.result.current.messages.setLoading(true));
  act(() => page.result.current.controller.handleSubmit('@first.ts'));
  tags = [{ displayPath: 'private.ts', absolutePath: '/workspace/private.ts' }];
  await act(async () => page.result.current.messages.setLoading(false));
  expect(sent).toHaveBeenCalledTimes(1);
  const line = sent.mock.calls[0][0];
  expect(JSON.parse(line.slice(line.indexOf(':') + 1))).toMatchObject({ fileTags: [file], provider: 'claude' });
});

it('binds history title edits to list id and commits history only for the matched transition', async () => {
  const page = mount();
  await act(async () => {});
  act(() => window.setHistoryData?.({ provider: 'claude', listId: 'list', success: true, sessions: [
    { sessionId: 'saved', provider: 'claude', title: 'Old', messageCount: 1 },
  ] }));
  await act(async () => page.result.current.controller.updateHistoryTitle('saved', 'New'));
  expect(sent).toHaveBeenCalledWith('update_title:' + JSON.stringify({
    sessionId: 'saved', title: 'New', provider: 'claude', listId: 'list',
  }));
  expect(page.result.current.session.historyData?.sessions?.[0].title).toBe('New');
  act(() => page.result.current.controller.loadHistorySession('saved', 'claude'));
  const token = window.__sessionTransitionToken;
  if (!token) throw new Error('Missing transition token');
  act(() => {
    window.clearMessages?.(90, 'old');
    window.setSessionId?.('stale', 'old');
    window.historyLoadComplete?.(0, 'old');
  });
  expect(page.result.current.session.currentSessionId).toBeFalsy();
  act(() => {
    window.sessionTransitionStarted?.('saved', 'New', token);
    window.clearMessages?.(10, token);
    window.setSessionId?.('saved', token);
    window.updateMessages?.(JSON.stringify([{ type: 'user', content: 'restored' }]), 11);
    window.historyLoadComplete?.(1, token);
  });
  expect(page.result.current.session.currentSessionId).toBe('saved');
  expect(page.result.current.messages.messages).toMatchObject([{ content: 'restored' }]);
  await act(async () => page.result.current.controller.updateHistoryTitle('saved', 'Local'));
  expect(sent).toHaveBeenLastCalledWith('update_title:' + JSON.stringify({
    sessionId: 'saved', title: 'Local', provider: 'claude',
  }));
  await act(async () => page.result.current.controller.handleSubmit('continue'));
  expect(sent.mock.calls.at(-1)?.[0]).toContain('"sessionId":"saved"');
});

it('retires an unconfirmed retry after reload when the CLI later confirms delivery', async () => {
  const page = mount();
  await act(async () => {});
  act(() => {
    window.setSessionId?.('s');
    page.result.current.messages.setLoading(true);
    window.onStreamStart?.();
    window.onSteerCapabilities?.(JSON.stringify({ steer: true, sessionId: 's' }));
  });
  act(() => page.result.current.controller.handleSubmit('once'));
  const [row] = page.result.current.controller.messageQueue;
  act(() => { page.result.current.controller.handleSteerFromQueue(row.id); });
  const { steerId } = page.result.current.controller.messageQueue[0];
  expect(steerId).toBeTruthy();
  act(() => window.onSteerReceipt?.(JSON.stringify({
    steerId, sessionId: 's', status: 'undelivered', reason: 'cancel_refused_disposed',
  })));
  expect(page.result.current.controller.messageQueue[0].status).toBe('steered-failed');
  page.unmount();
  const reload = mount();
  await act(async () => {});
  act(() => window.onSteerReceipt?.(JSON.stringify({ steerId, sessionId: 'other', status: 'folded' })));
  expect(reload.result.current.controller.messageQueue).toHaveLength(1);
  act(() => window.onSteerReceipt?.(JSON.stringify({ steerId, sessionId: 's', status: 'folded' })));
  expect(reload.result.current.controller.messageQueue).toHaveLength(0);
  expect(sent).toHaveBeenCalledTimes(0);
});

it('keeps a refused message manual until the matching stop succeeds, and allows retry after refusal', async () => {
  const page = mount();
  await act(async () => {});
  sent.mockResolvedValueOnce(false);
  await act(async () => page.result.current.controller.handleSubmit('manual', [attachment]));
  const [row] = page.result.current.controller.messageQueue;
  act(() => page.result.current.messages.setLoading(true));
  act(() => page.result.current.controller.handleSubmit('earlier'));
  act(() => page.result.current.controller.reorderMessageQueue([page.result.current.controller.messageQueue[1].id, row.id]));
  const original = page.result.current.controller.messageQueue;
  const retry = () => page.result.current.controller.handleSendQueuedMessage?.(row.id);
  sent.mockClear();
  let settle: ((ok: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  act(() => { retry(); retry(); page.result.current.controller.interruptSession(); });
  expect(sent).toHaveBeenCalledExactlyOnceWith('interrupt_session:');
  expect(page.result.current.controller.messageQueue).toEqual(original);
  await act(async () => { settle?.(false); });
  expect(page.result.current.controller.messageQueue).toEqual(original);
  expect(page.result.current.messages.loading).toBe(true);
  expect(page.result.current.ui.toasts.at(-1)?.type).toBe('error');
  await act(async () => { retry(); });
  expect(sent).toHaveBeenCalledTimes(2);
  expect(page.result.current.controller.messageQueue[0].id).toBe(row.id);
  await act(async () => page.result.current.messages.setLoading(false));
  expect(sent).toHaveBeenCalledTimes(3);
  expect(sent.mock.calls[2][0]).toContain('"text":"manual"');
  expect(page.result.current.controller.messageQueue).toMatchObject([{ content: 'earlier' }]);
});

it('does not promote a manual row if the stream ends before a negative stop acknowledgement', async () => {
  const page = mount();
  await act(async () => {});
  sent.mockResolvedValueOnce(false);
  await act(async () => page.result.current.controller.handleSubmit('manual', [attachment]));
  const [row] = page.result.current.controller.messageQueue;
  act(() => page.result.current.messages.setLoading(true));
  let settle: ((ok: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  act(() => { page.result.current.controller.handleSendQueuedMessage?.(row.id); });
  await act(async () => page.result.current.messages.setLoading(false));
  await act(async () => { settle?.(false); });
  expect(sent.mock.calls.map(([payload]) => payload.split(':')[0])).toEqual(['send_message_with_attachments', 'interrupt_session']);
  expect(page.result.current.controller.messageQueue).toMatchObject([{ manual: true, id: row.id, attachments: [attachment] }]);
});

it('reports an unconfirmed stop and ignores late successes after the target changes', async () => {
  const page = mount();
  await act(async () => {});
  act(() => page.result.current.messages.setLoading(true));
  sent.mockRejectedValueOnce(new Error('control timed out'));
  await act(async () => { page.result.current.controller.interruptSession(); });
  expect(sent).toHaveBeenCalledExactlyOnceWith('interrupt_session:');
  expect(page.result.current.ui.toasts.at(-1)?.type).toBe('error');
  expect(page.result.current.messages.loading).toBe(true);
  act(() => {
    page.result.current.controller.handleSubmit('first');
    page.result.current.controller.handleSubmit('second');
  });
  const original = page.result.current.controller.messageQueue;
  let settle: ((ok: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  act(() => { page.result.current.controller.handleSendQueuedMessage?.(original[1].id); });
  act(() => { window.dispatchEvent(new CustomEvent('ccgui-turn', { detail: { turnId: 'new' } })); });
  await act(async () => { settle?.(true); });
  expect(page.result.current.controller.messageQueue).toEqual(original);
  await act(async () => { page.result.current.controller.interruptSession(); });
  expect(sent).toHaveBeenCalledTimes(3);
});

it('preserves a pending stop across the first session id and waits for confirmation after the stream ends', async () => {
  const page = mount();
  await act(async () => {});
  act(() => page.result.current.messages.setLoading(true));
  act(() => {
    page.result.current.controller.handleSubmit('first');
    page.result.current.controller.handleSubmit('priority');
  });
  const original = page.result.current.controller.messageQueue;
  let settle: ((ok: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  act(() => { page.result.current.controller.handleSendQueuedMessage?.(original[1].id); });
  act(() => window.setSessionId?.('allocated'));
  act(() => { window.dispatchEvent(new CustomEvent('ccgui-turn', { detail: {} })); });
  await act(async () => page.result.current.messages.setLoading(false));
  expect(sent).toHaveBeenCalledExactlyOnceWith('interrupt_session:');
  expect(page.result.current.controller.messageQueue).toEqual(original);
  await act(async () => { settle?.(true); });
  expect(sent).toHaveBeenCalledTimes(2);
  expect(sent.mock.calls[1][0]).toContain('"text":"priority"');
  expect(page.result.current.controller.messageQueue).toEqual([original[0]]);
});

it('echoes native delivery identity for show, answer, close and malformed question errors', async () => {
  const bridge = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const page = mount();
  await act(async () => {});
  const identity = {interactionKey:'k',dialogToken:'t',deliverySequence:41};
  const event = {kind:'interactionRequested',...identity,payload:{ method:'item/tool/requestUserInput',
    params:{questions:[{id:'color',question:'color',options:[{label:'blue'}]}]}}};
  act(() => window.onCodexRuntimeEvent?.(JSON.stringify(event)));
  expect(page.result.current.dialogs.askUserQuestionDialogOpen).toBe(true);
  await act(async () => { page.result.current.dialogs.handleAskUserQuestionSubmit('k', {color:'blue'}); });
  act(() => window.onCodexRuntimeEvent?.(JSON.stringify({...event,resolved:true,deliverySequence:42})));
  act(() => window.onCodexRuntimeEvent?.(JSON.stringify({...event,payload:{...event.payload,params:{}}})));
  const sentEvents = bridge.mock.calls.map(([line])=>line).filter(line=>line.startsWith('codex_interaction_'));
  expect(sentEvents.map(line=>line.split(':')[0])).toEqual(['codex_interaction_delivery_ack','codex_interaction_response',
    'codex_interaction_delivery_ack','codex_interaction_error']);
  expect(JSON.parse(sentEvents[1].slice(sentEvents[1].indexOf(':')+1))).toMatchObject(identity);
  expect(sentEvents[2]).toContain('"phase":"close"');
});

it.each(['direct', 'queued'])('does not claim that a refused %s Claude /plan changed the mode', async origin => {
  const page = mount();
  await act(async () => {});
  sent.mockResolvedValueOnce(false);
  if (origin === 'direct') {
    await act(async () => page.result.current.controller.handleSubmit('/plan'));
  } else {
    await act(async () => page.result.current.controller.handleSubmit('/plan', undefined, undefined, 'outgoing'));
  }
  expect(sent).toHaveBeenCalledExactlyOnceWith('set_mode:plan');
  expect(page.result.current.ui.toasts.some(toast => toast.type === 'info')).toBe(false);
  expect(page.result.current.messages.messages).toHaveLength(0);
});

it.each(['direct', 'queued'])('waits for the %s Claude /plan receipt before sending the next turn', async origin => {
  const page = mount();
  await act(async () => {});
  let finish: (ok: boolean) => void = () => { throw new Error('No mode request'); };
  sent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const target = origin === 'queued' ? 'outgoing' : undefined;
  await act(async () => page.result.current.controller.handleSubmit('/plan', undefined, undefined, target));
  await act(async () => page.result.current.controller.handleSubmit('query', undefined, undefined, target));
  expect(sent).toHaveBeenCalledExactlyOnceWith('set_mode:plan');
  expect(page.result.current.controller.messageQueue).toMatchObject([
    { content: '/plan', status: 'sending' }, { content: 'query' },
  ]);
  await act(async () => finish(true));
  expect(sent).toHaveBeenCalledTimes(2);
  expect(sent.mock.calls[1][0]).toMatch(/^send_message:/);
  expect(sent.mock.calls[1][0]).toContain('"permissionMode":"plan"');
  expect(page.result.current.controller.messageQueue).toHaveLength(0);
});

it('keeps a rejected Claude /plan and its dependent turn paused until a manual retry', async () => {
  const page = mount();
  await act(async () => {});
  sent.mockResolvedValueOnce(false);
  await act(async () => {
    for (const text of ['/plan', 'query']) page.result.current.controller.handleSubmit(text, undefined, undefined, 'outgoing');
  });
  expect(sent).toHaveBeenCalledExactlyOnceWith('set_mode:plan');
  expect(page.result.current.controller.messageQueue).toMatchObject([{ content: '/plan', manual: true }, { content: 'query' }]);
  const [plan] = page.result.current.controller.messageQueue;
  await act(async () => page.result.current.controller.handleSendQueuedMessage?.(plan.id));
  expect(sent).toHaveBeenCalledTimes(3);
  expect(sent.mock.calls[1][0]).toBe('set_mode:plan');
  expect(sent.mock.calls[2][0]).toContain('"permissionMode":"plan"');
});

it.each([1, 2])('isolates a late Claude mode receipt on reload into binding %s', async binding => {
  const page = mount();
  await act(async () => {});
  let finish: (ok: boolean) => void = () => { throw new Error('No mode request'); };
  sent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => {
    page.result.current.controller.handleSubmit('/plan');
    page.result.current.controller.handleSubmit('query');
  });
  expect(sent).toHaveBeenCalledExactlyOnceWith('set_mode:plan');
  page.unmount();
  window.__ccguiBinding = binding;
  const reload = mount();
  await act(async () => finish(true));
  expect(reload.result.current.controller.messageQueue).toMatchObject(binding === 2 ? [] : [
    { content: '/plan', manual: true }, { content: 'query', manual: true },
  ]);
  expect(sent).toHaveBeenCalledTimes(1);
});

it('reconciles tool results only after the VS Code page is complete, preserving live tools', async () => {
  window.__deniedToolIds = new Set();
  const page = mount();
  const sessionId = 'history-tools';
  const info = { pageId: 'latest', provider: 'claude', sessionId, mode: 'replace' as const,
    totalTurns: 2, fromTurn: 1, toTurn: 2, loadedMessageCount: 2, hasMore: true };
  await act(async () => {});
  const tools = (id: string) => ({ type: 'assistant' as const, content: '', raw: {
    content: [{ type: 'tool_use' as const, name: 'Read', id, input: {} }],
  } });
  const deliver = (detail: unknown) => window.dispatchEvent(new CustomEvent('ccgui-history', { detail }));
  act(() => {
    window.setSessionId?.(sessionId);
    window.onStreamStart?.();
    page.result.current.messages.setMessages([{ type: 'user', content: 'live' }, tools('running')]);
  });
  act(() => { deliver({ type: 'history_window', info }); });
  expect(requestEarlier(info)).toBe(true);
  const request = JSON.parse(sent.mock.calls.at(-1)?.[0].split('_page:')[1] ?? '{}');
  const chunk = JSON.stringify([{ type: 'user', content: 'previous', raw: { uuid: 'prompt' } }, tools('interrupted')]);
  const part = { type: 'history_part', requestId: request.requestId, count: 1, index: 0, chunk, serializedChars: chunk.length,
    info: { ...info, pageId: 'earlier', mode: 'prepend', fromTurn: 0, toTurn: 1, hasMore: false } };
  act(() => { deliver({ ...part, requestId: 'stale' }); });
  expect(window.__deniedToolIds.size).toBe(0);
  act(() => { deliver(part); });
  expect(page.result.current.messages.messages).toHaveLength(4);
  expect([...window.__deniedToolIds]).toEqual(['interrupted']);
  act(() => page.result.current.messages.setMessages(rows => [...rows, {
    type: 'user', content: '', raw: { content: [{ type: 'tool_result', tool_use_id: 'interrupted', content: 'late' }] },
  }]));
  expect(window.__deniedToolIds.size).toBe(0);
});

it.each([false, true])('keeps new input behind a rejected Claude /plan, reload=%s', async reload => {
  let page = mount();
  await act(async () => {});
  await act(async () => window.applyBackendTabState?.(JSON.stringify({ provider: 'claude', permissionMode: 'bypassPermissions' })));
  sent.mockClear();
  sent.mockResolvedValueOnce(false);
  await act(async () => page.result.current.controller.handleSubmit('/plan'));
  if (reload) {
    page.unmount();
    page = mount();
    await act(async () => {});
  }
  const [row] = page.result.current.controller.messageQueue;
  expect(row).toMatchObject({ manual: true, content: '/plan' });
  await act(async () => page.result.current.controller.handleSubmit('query'));
  expect(sent).toHaveBeenCalledExactlyOnceWith('set_mode:plan');
  expect(page.result.current.controller.messageQueue).toMatchObject([{ content: '/plan', manual: true }, { content: 'query' }]);
  await act(async () => page.result.current.controller.handleSendQueuedMessage?.(row.id));
  expect(sent).toHaveBeenCalledTimes(3);
  expect(sent.mock.calls[1][0]).toBe('set_mode:plan');
  expect(sent.mock.calls.at(-1)?.[0]).toContain('"permissionMode":"plan"');
  expect(page.result.current.controller.messageQueue).toHaveLength(0);
});

it('rejects a malformed nested text block before advancing the message sequence', async () => {
  window.__minAcceptedUpdateSequence = 0;
  window.__previousTurnSequence = undefined;
  const page = mount();
  await act(async () => {});
  const initial = [{ type: 'assistant', content: 'retained' }];
  act(() => window.updateMessages?.(JSON.stringify(initial), 2));
  const blocks = [{ type: 'text', text: 'test' }, { type: 'text', text: {} }];
  const incoming = [{ type: 'assistant', content: 'test', raw: { message: { content: blocks } } }];
  act(() => window.updateMessages?.(JSON.stringify(incoming), 4));
  const afterBad = [window.__minAcceptedUpdateSequence, page.result.current.messages.messages[0]?.content];
  act(() => window.updateMessages?.(JSON.stringify([{ type: 'assistant', content: 'corrected' }]), 3));
  expect([afterBad, window.__minAcceptedUpdateSequence, page.result.current.messages.messages[0]?.content])
    .toEqual([[2, 'retained'], 3, 'corrected']);
});

it('keeps a second native Codex call when its item id is reused in a different turn', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  window.__deniedToolIds = new Set();
  const page = mount();
  await act(async () => {});
  act(() => window.setSessionId?.('thread'));
  const native = (turn: string, command: string) => ({
    type: 'assistant', content: '', raw: {
      type: 'assistant', codexThreadId: 'thread', codexTurnId: turn, codexItemId: 'same',
      uuid: 'codex:thread:' + turn + ':same', codexItemType: 'commandExecution',
      codexAuthoritative: true, codexSnapshot: true, historySource: 'native',
      message: { role: 'assistant', content: [{ type: 'tool_use', id: 'same', name: 'Bash', input: { command } }] },
    },
  });
  const receipt = { type: 'user', content: '', raw: {
    codexTurnId: 't1', codexItemId: 'same:result', uuid: 'codex:thread:t1:same:result', codexSnapshot: true,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'same', content: 'done' }] },
  } };
  const rows = [{ type: 'user', content: 'first' }, native('t1', 'pwd'), receipt,
    { type: 'user', content: 'new' }, native('t2', 'ls')];
  act(() => {
    window.updateMessages?.(JSON.stringify(rows), 17);
    window.historyLoadComplete?.(rows.length);
  });
  expect([page.result.current.messages.messages.length, [...window.__deniedToolIds]]).toEqual([5, ['same']]);
});
