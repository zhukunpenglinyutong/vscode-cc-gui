import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../i18n/config';
import { sendBridgeEvent } from '../utils/bridge';
import { useDialogManagement } from './useDialogManagement';

vi.mock('../utils/bridge', () => ({ sendBridgeEvent: vi.fn(), openBrowserExternal: vi.fn() }));

const addToast = vi.fn();
const send = vi.fn<(payload: string) => Promise<boolean>>();
const request = (dialogToken: string) => ({
  channelId: 'same', requestId: 'same', toolName: 'command', inputs: {}, questions: [],
  dialogToken, deadlineMs: Date.now() + 10000,
});

beforeEach(() => {
  vi.clearAllMocks();
  send.mockResolvedValue(true);
  window.__ccguiPageState = { getState: vi.fn(), setState: vi.fn() };
  window.__ccguiRequest = send;
});

afterEach(() => {
  cleanup();
  delete window.__ccguiRequest;
  delete window.__ccguiPageState;
});

it('keeps all three queues pending through a receipt and ignores closes without a matching token', async () => {
  const { result } = renderHook(() => useDialogManagement({ t: i18n.t, addToast }));
  const first = request('first');
  const second = request('second');
  act(() => {
    for (const item of [first, second]) {
      result.current.openPermissionDialog(item);
      result.current.openAskUserQuestionDialog({ ...item });
      result.current.openPlanApprovalDialog({ ...item });
    }
  });
  await act(async () => {
    for (let i = 0; i < 2; i++) {
      expect(result.current.handlePermissionApprove('same')).toBe(false);
      expect(result.current.handleAskUserQuestionCancel('same')).toBe(false);
      expect(result.current.handlePlanApprovalReject('same')).toBe(false);
    }
  });
  expect(send.mock.calls.map(([line]) => line.split(':')[0])).toEqual([
    'permission_decision', 'ask_user_question_response', 'plan_approval_response',
  ]);
  expect(sendBridgeEvent).not.toHaveBeenCalled();
  act(() => {
    result.current.forceClosePermissionDialog('same');
    result.current.forceCloseAskUserQuestionDialog(null);
    result.current.forceClosePlanApprovalDialog('same', 'stale');
  });
  expect(result.current.currentPermissionRequest).toBe(first);
  expect(result.current.currentAskUserQuestionRequest).toEqual(first);
  expect(result.current.currentPlanApprovalRequest).toEqual(first);
  act(() => {
    result.current.forceClosePermissionDialog('same', 'first');
    result.current.forceCloseAskUserQuestionDialog('same', 'first');
    result.current.forceClosePlanApprovalDialog('same', 'first');
  });
  expect(result.current.currentPermissionRequest).toBe(second);
  expect(result.current.currentAskUserQuestionRequest).toEqual(second);
  expect(result.current.currentPlanApprovalRequest).toEqual(second);
});

it('allows an explicit retry of a rejected response with the same token', async () => {
  const { result } = renderHook(() => useDialogManagement({ t: i18n.t, addToast }));
  const first = request('first');
  act(() => result.current.openPermissionDialog(first));
  send.mockResolvedValueOnce(false);
  await act(async () => { result.current.handlePermissionSkip('same'); });
  expect(result.current.currentPermissionRequest).toBe(first);
  expect(addToast).toHaveBeenCalledWith(i18n.t('chat.bridgeUnavailable'), 'error');
  await act(async () => { result.current.handlePermissionSkip('same'); });
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
});

it('echoes the host delivery sequence on Codex permission and input decisions', () => {
  const { result } = renderHook(() => useDialogManagement({ t: i18n.t, addToast }));
  act(() => {
    result.current.openPermissionDialog({ ...request('a'), codexInteractionKey: 'permission', deliverySequence: 3 });
    result.current.openAskUserQuestionDialog({ ...request('b'), codexInteractionKey: 'question', deliverySequence: 4 });
  });
  act(() => {
    result.current.handlePermissionApprove('same');
    result.current.handleAskUserQuestionCancel('same');
  });
  expect(sendBridgeEvent).toHaveBeenCalledWith('codex_interaction_response', expect.stringContaining('"deliverySequence":3'));
  expect(sendBridgeEvent).toHaveBeenCalledWith('codex_interaction_response', expect.stringContaining('"deliverySequence":4'));
  expect(send).not.toHaveBeenCalled();
});

it('keeps pending requests in order if a close, replay and new request share one render', () => {
  const { result } = renderHook(() => useDialogManagement({ t: i18n.t, addToast }));
  const second = request('second');
  const third = request('third');
  act(() => {
    result.current.openPermissionDialog(request('first'));
    result.current.openPermissionDialog(second);
    result.current.forceClosePermissionDialog('same', 'first');
    result.current.openPermissionDialog(third);
    result.current.openPermissionDialog({ ...second });
  });
  expect(result.current.currentPermissionRequest).toBe(second);
  const oldApprove = result.current.handlePermissionApprove;
  act(() => result.current.forceClosePermissionDialog('same', 'second'));
  expect(result.current.currentPermissionRequest).toBe(third);
  act(() => { oldApprove('same'); });
  expect(send).not.toHaveBeenCalled();
  act(() => result.current.forceClosePermissionDialog('same', 'third'));
  expect(result.current.currentPermissionRequest).toBeNull();
});
