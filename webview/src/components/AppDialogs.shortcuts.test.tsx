import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { DialogProvider, useDialogs } from '../contexts/DialogContext';
import { UIStateProvider } from '../contexts/UIStateContext';
import { registerPermissionCallbacks } from '../hooks/windowCallbacks/registerCallbacks/permissionCallbacks';
import { APP_VERSION } from '../version/version';
import { AppDialogs } from './AppDialogs';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: unknown) => typeof fallback === 'string' ? fallback : key,
  }),
}));
vi.mock('./MarkdownBlock', () => ({ default: ({ content }: { content: string }) => <div>{content}</div> }));

const noop = () => {};
const decisions = vi.fn<(body: string) => Promise<boolean>>();
function DialogPage({ interrupt = false }: { interrupt?: boolean }) {
  const dialogs = useDialogs();
  useEffect(() => { registerPermissionCallbacks(dialogs); }, []);
  return <AppDialogs currentProvider="claude" showNewSessionConfirm={false} showInterruptConfirm={interrupt}
    onConfirmNewSession={noop} onCancelNewSession={noop} onConfirmInterrupt={noop} onCancelInterrupt={noop}
    rewindableMessages={[]} onRewindSelect={noop} onRewindSelectCancel={noop} onRewindConfirm={noop}
    onRewindCancel={noop} />;
}

const page = (interrupt = false) => (
  <UIStateProvider><DialogProvider><DialogPage interrupt={interrupt} /></DialogProvider></UIStateProvider>
);
const deadlineMs = 30_000;
const showPermission = () => window.showPermissionDialog?.(JSON.stringify({
  channelId: 'tool', toolName: 'Bash', inputs: { command: 'echo ok' }, dialogToken: 'tool-token', deadlineMs,
}));
const showPlan = () => window.showPlanApprovalDialog?.(JSON.stringify({
  requestId: 'plan', toolName: 'ExitPlanMode', plan: 'Review plan', dialogToken: 'plan-token', deadlineMs,
}));
const key = (value: string) => act(async () => { fireEvent.keyDown(window, { key: value }); });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  localStorage.setItem('lastSeenChangelogVersion', APP_VERSION);
  decisions.mockReset().mockResolvedValue(true);
  window.__ccguiRequest = decisions;
  window.sendToJava = vi.fn();
});

afterEach(() => {
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
  delete window.__ccguiRequest;
  delete window.sendToJava;
});

it('Enter answers only the visible plan, then the waiting tool after the exact close', async () => {
  render(page());
  act(showPlan);
  act(showPermission);
  await key('Enter');
  expect(decisions).toHaveBeenCalledTimes(1);
  expect(decisions.mock.calls[0][0]).toContain('plan_approval_response:');
  expect(screen.queryByText('echo ok')).toBeNull();
  act(() => window.forceClosePlanApprovalDialog?.('plan', 'stale'));
  await key('1');
  expect(decisions).toHaveBeenCalledTimes(1);
  act(() => window.forceClosePlanApprovalDialog?.('plan', 'plan-token'));
  expect(screen.getByText('echo ok')).toBeTruthy();
  await key('Enter');
  expect(decisions).toHaveBeenCalledTimes(2);
  expect(decisions.mock.calls[1][0]).toContain('permission_decision:');
});

it('a waiting tool cannot consume number keys while answering a question or confirming an interruption', async () => {
  const view = render(page());
  act(() => window.showAskUserQuestionDialog?.(JSON.stringify({
    requestId: 'ask', toolName: 'AskUserQuestion', dialogToken: 'ask-token', deadlineMs,
    questions: [{ question: 'Pick one', options: ['Red', 'Blue'] }],
  })));
  act(showPermission);
  expect(screen.getByText('Pick one')).toBeTruthy();
  await key('2');
  expect(decisions).not.toHaveBeenCalled();
  view.rerender(page(true));
  act(() => window.forceCloseAskUserQuestionDialog?.('ask', 'ask-token'));
  await key('1');
  expect(decisions).not.toHaveBeenCalled();
  view.rerender(page());
  await key('1');
  expect(decisions).toHaveBeenCalledTimes(1);
  expect(decisions.mock.calls[0][0]).toContain('permission_decision:');
});

it('does not restart a queued plan deadline or send a decision when it has expired', async () => {
  render(page());
  act(showPermission);
  act(showPlan);
  expect(screen.queryByText('Review plan')).toBeNull();
  act(() => { vi.advanceTimersByTime(deadlineMs); });
  act(() => window.forceClosePermissionDialog?.('tool', 'tool-token'));
  await key('Enter');
  expect(decisions).not.toHaveBeenCalled();
  act(() => window.forceClosePlanApprovalDialog?.('plan', 'plan-token'));
  expect(screen.queryByText('Review plan')).toBeNull();
});
