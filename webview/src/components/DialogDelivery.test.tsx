import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { createInstance } from 'i18next';
import { useDialogManagement } from '../hooks/useDialogManagement';
import { registerPermissionCallbacks } from '../hooks/windowCallbacks/registerCallbacks/permissionCallbacks';
import { readDialogDraft } from '../utils/dialogStateStorage';
import { readPageState } from '../contexts/pageState';
import PermissionDialog from './PermissionDialog';
import AskUserQuestionDialog from './AskUserQuestionDialog';
import PlanApprovalDialog from './PlanApprovalDialog';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: unknown) => typeof fallback === 'string' ? fallback : key,
  }),
}));
vi.mock('./MarkdownBlock', () => ({ default: ({ content }: { content: string }) => <div>{content}</div> }));

const t = await createInstance().init({ lng: 'en', resources: {} });
const request = {
  channelId: 'C', requestId: 'C', dialogToken: 'token', deadlineMs: 30_000, toolName: 'test',
  inputs: { command: 'example' }, plan: 'plan',
  questions: [{ question: 'Pick one', header: 'Color', multiSelect: false,
    options: [{ label: 'Red', description: '' }, { label: 'Blue', description: '' }] }],
};

function Dialogs({ covered = false }: { covered?: boolean }) {
  const dialogs = useDialogManagement({ t });
  useEffect(() => { registerPermissionCallbacks(dialogs); }, []);
  return <>
    <PermissionDialog isOpen={!covered && dialogs.permissionDialogOpen} request={dialogs.currentPermissionRequest}
      onApprove={dialogs.handlePermissionApprove} onApproveAlways={dialogs.handlePermissionApproveAlways}
      onSkip={dialogs.handlePermissionSkip} />
    <AskUserQuestionDialog isOpen={dialogs.askUserQuestionDialogOpen} request={dialogs.currentAskUserQuestionRequest}
      onSubmit={dialogs.handleAskUserQuestionSubmit} onCancel={dialogs.handleAskUserQuestionCancel} />
    <PlanApprovalDialog isOpen={dialogs.planApprovalDialogOpen} request={dialogs.currentPlanApprovalRequest}
      onApprove={dialogs.handlePlanApprovalApprove} onReject={dialogs.handlePlanApprovalReject} />
  </>;
}

const cases = [
  { kind: 'permission', show: 'showPermissionDialog', close: 'forceClosePermissionDialog', submit: 'permission.allow', event: 'permission_decision' },
  { kind: 'askUserQuestion', show: 'showAskUserQuestionDialog', close: 'forceCloseAskUserQuestionDialog', submit: '提交', event: 'ask_user_question_response' },
  { kind: 'planApproval', show: 'showPlanApprovalDialog', close: 'forceClosePlanApprovalDialog', submit: '批准并执行', event: 'plan_approval_response' },
] as const;
const decisions = vi.fn<(body: string) => Promise<boolean>>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  decisions.mockReset().mockResolvedValue(true);
  let state: unknown = { ccguiChat: { key: 'P', draft: 'unrelated' } };
  window.__ccguiPageState = { getState: () => state, setState: value => { state = structuredClone(value); } };
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'P';
  window.__ccguiRequest = decisions;
  window.sendToJava = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  delete window.__ccguiPageState;
  delete window.__CCGUI_DRAFT_CACHE_KEY__;
  delete window.__ccguiRequest;
  delete window.sendToJava;
  sessionStorage.clear();
});

it.each(cases)('retains $kind and its draft until the exact close, even after acceptance', async ({ kind, show, close, submit, event }) => {
  render(<Dialogs />);
  act(() => window[show]?.(JSON.stringify(request)));
  if (kind === 'askUserQuestion') fireEvent.click(screen.getByText('Blue'));
  const click = () => fireEvent.click(screen.getByText(submit));
  await act(async () => { click(); });
  expect(readDialogDraft(kind, 'C', 30_000, 'token')).not.toBeNull();
  expect(decisions.mock.calls[0][0]).toContain(event + ':');
  click();
  expect(decisions).toHaveBeenCalledTimes(1);
  act(() => window[close]?.('C', 'retired'));
  act(() => window[close]?.('C'));
  expect(screen.getByText(submit)).toBeTruthy();
  act(() => window[close]?.('C', 'token'));
  expect(screen.queryByText(submit)).toBeNull();
  expect(readDialogDraft(kind, 'C', 30_000, 'token')).toBeNull();
  expect(readPageState().draft).toBe('unrelated');
  expect(window.sendToJava).toHaveBeenCalledWith('dialog_delivery_ack:' + JSON.stringify({
    functionName: close, targetId: 'C', dialogToken: 'token',
  }));
});

it('keeps answers across webview recreation, only retries on a new user click and rejects other owners', async () => {
  const first = render(<Dialogs />);
  act(() => window.showAskUserQuestionDialog?.(JSON.stringify(request)));
  fireEvent.click(screen.getByText('Blue'));
  first.unmount();
  sessionStorage.clear();
  window.name = '';
  expect(readDialogDraft('askUserQuestion', 'C', 30_000, 'token')).toMatchObject({ answers: { 'Pick one': ['Blue'] } });
  expect(readDialogDraft('askUserQuestion', 'other', 30_000, 'token')).toBeNull();
  expect(readDialogDraft('askUserQuestion', 'C', 30_001, 'token')).toBeNull();
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'Q';
  expect(readDialogDraft('askUserQuestion', 'C', 30_000, 'token')).toBeNull();
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'P';
  render(<Dialogs />);
  act(() => window.showAskUserQuestionDialog?.(JSON.stringify(request)));
  expect(decisions).not.toHaveBeenCalled();
  decisions.mockResolvedValueOnce(false);
  const click = () => act(async () => { fireEvent.click(screen.getByText('提交')); });
  await click();
  expect(decisions).toHaveBeenCalledTimes(1);
  expect(readDialogDraft('askUserQuestion', 'C', 30_000, 'token')).toMatchObject({ answers: { 'Pick one': ['Blue'] } });
  fireEvent.click(screen.getByText('Red'));
  await click();
  expect(decisions).toHaveBeenCalledTimes(2);
  expect(decisions.mock.calls[1][0]).toContain('"Pick one":"Red"');
  act(() => { vi.advanceTimersByTime(31_000); });
  expect(decisions).toHaveBeenCalledTimes(2);
  expect(readDialogDraft('askUserQuestion', 'C', 30_000, 'token')).toBeNull();
});

it('releases a rejected decision for manual retry but never lets a late rejection unlock its successor', async () => {
  const reject: (() => void)[] = [];
  decisions.mockImplementation(() => new Promise<boolean>(resolve => reject.push(() => resolve(false))));
  render(<Dialogs />);
  const click = () => fireEvent.keyDown(window, { key: '1' });
  act(() => window.showPermissionDialog?.(JSON.stringify(request)));
  click();
  click();
  expect(decisions).toHaveBeenCalledTimes(1);
  act(() => window.forceClosePermissionDialog?.('C', 'token'));
  act(() => window.showPermissionDialog?.(JSON.stringify({ ...request, dialogToken: 'next' })));
  click();
  await act(async () => { reject[0](); });
  click();
  expect(decisions).toHaveBeenCalledTimes(2);
  await act(async () => { reject[1](); });
  click();
  expect(decisions).toHaveBeenCalledTimes(3);
  expect(decisions.mock.calls[2][0]).toContain('"dialogToken":"next"');
});

it('refuses expired or unowned shows before they block the next valid dialog', () => {
  render(<Dialogs />);
  act(() => {
    window.showPermissionDialog?.(JSON.stringify({ ...request, dialogToken: undefined }));
    window.showPermissionDialog?.(JSON.stringify({ ...request, deadlineMs: -1 }));
    window.showPermissionDialog?.(JSON.stringify({ ...request, deadlineMs: 'later' }));
  });
  expect(screen.queryByText('permission.allow')).toBeNull();
  act(() => window.showPermissionDialog?.(JSON.stringify(request)));
  expect(screen.getByText('permission.allow')).toBeTruthy();
  expect(decisions).not.toHaveBeenCalled();
});

it('keeps the same pending receipt when another modal temporarily covers a permission dialog', async () => {
  let reject: () => void = () => {};
  decisions.mockImplementationOnce(() => new Promise<boolean>(resolve => { reject = () => resolve(false); }));
  const view = render(<Dialogs />);
  act(() => window.showPermissionDialog?.(JSON.stringify(request)));
  const click = () => fireEvent.keyDown(window, { key: '1' });
  click();
  view.rerender(<Dialogs covered />);
  view.rerender(<Dialogs />);
  click();
  expect(decisions).toHaveBeenCalledTimes(1);
  await act(async () => { reject(); });
  click();
  expect(decisions).toHaveBeenCalledTimes(2);
});
