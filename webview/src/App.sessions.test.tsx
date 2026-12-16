import { act, fireEvent, render, screen } from '@testing-library/react';
import App from './App';
import { DialogProvider } from './contexts/DialogContext';
import { MessagesProvider } from './contexts/MessagesContext';
import { SessionProvider } from './contexts/SessionContext';
import { TaskEventProvider } from './contexts/SubagentContext';
import { UIStateProvider } from './contexts/UIStateContext';
import { readPageState } from './contexts/pageState';

vi.mock('./components/settings', () => ({ default: () => null }));
vi.mock('./components/AppDialogs', () => ({ AppDialogs: () => null }));
vi.mock('./components/shared/ProviderModelIcon', () => ({ ProviderModelIcon: () => null }));
const file = { id: 'p', fileName: 'p.png', mediaType: 'image/png', data: 'UA==' };

function mountChat(isRunning = false, withDraft = true, sessionId: string | null = 'same') {
  const queue = isRunning ? [{ id: 'queued', content: 'next', queuedAt: 1, attachments: [file] }] : [];
  let state: unknown = {
    ccguiChat: { key: 'P', sessionId, draft: withDraft ? 'draft P' : '', attachments: withDraft ? [file] : [], queue, loading: isRunning },
  };
  const request = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'P';
  window.__ccguiPageState = { getState: () => state, setState: next => { state = structuredClone(next); } };
  window.__ccguiRequest = request;
  window.sendToJava = vi.fn();
  render(
    <UIStateProvider>
      <SessionProvider>
        <TaskEventProvider>
          <MessagesProvider><DialogProvider><App /></DialogProvider></MessagesProvider>
        </TaskEventProvider>
      </SessionProvider>
    </UIStateProvider>,
  );
  act(() => window.updateDependencyStatus?.('{"claude-sdk":{"installed":true},"codex-sdk":{"installed":true}}'));
  return request;
}

function target(selector: string) {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Missing element ${selector}`);
  return element;
}

function checkDraft() {
  expect(target('.input-editable').innerText).toBe('draft P');
  expect(screen.getByAltText('p.png').getAttribute('src')).toBe('data:image/png;base64,UA==');
}

afterEach(() => {
  delete window.__CCGUI_DRAFT_CACHE_KEY__;
  delete window.__ccguiPageState;
  delete window.__ccguiRequest;
  delete window.sendToJava;
  window.__sessionTransitioning = false;
});

it('keeps the real editable and thumbnail on refusal and consumes them once on manual retry', async () => {
  const request = mountChat();
  checkDraft();
  const submit = () => act(async () => { document.dispatchEvent(new Event('ideaSend')); });
  await submit();
  checkDraft();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).toMatch(/^send_message_with_attachments:/);
  await submit();
  expect(request).toHaveBeenCalledTimes(2);
  expect(target('.input-editable').innerText).toBe('');
  expect(document.querySelector('.attachment-thumbnail')).toBeNull();
  expect(readPageState().messages).toMatchObject([{ content: 'draft P' }]);
});

it('preserves draft and queue when history load fails and clears both before remount on acceptance', async () => {
  const request = mountChat(true);
  checkDraft();
  act(() => window.setHistoryData?.({
    success: true, sessions: [{ sessionId: 'other', provider: 'claude', title: 'other history', messageCount: 2 }],
  }));
  const selectHistory = async () => {
    fireEvent.click(target('.header .codicon-history'));
    await act(async () => { fireEvent.click(screen.getByText('other history')); });
  };
  await selectHistory();
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(target('.back-button'));
  checkDraft();
  expect(screen.getByText('next')).toBeTruthy();
  await selectHistory();
  expect(request).toHaveBeenCalledTimes(2);
  expect(target('.input-editable').innerText).toBe('');
  expect(screen.queryByAltText('p.png')).toBeNull();
  expect(screen.queryByText('next')).toBeNull();
  expect(readPageState()).toMatchObject({ draft: '', attachments: [], queue: [], sessionId: 'other' });
});

it.each(['new', 'codex'])('only clears the outgoing draft on accepted %s transition', async action => {
  const request = mountChat();
  const change = async () => {
    if (action === 'codex') {
      fireEvent.click(target('.button-area .selector-button[title$="Claude Code"]'));
      await act(async () => { fireEvent.click(target('[data-provider-id="codex"]')); });
    } else {
      await act(async () => { fireEvent.click(target('.header .codicon-plus')); });
    }
  };
  await change();
  expect(request).toHaveBeenCalledTimes(1);
  expect(target('.button-area').dataset.provider).toBe('claude');
  checkDraft();
  await change();
  expect(request).toHaveBeenCalledTimes(2);
  expect(target('.button-area').dataset.provider).toBe(action === 'codex' ? 'codex' : 'claude');
  expect(target('.input-editable').innerText).toBe('');
  expect(screen.queryByAltText('p.png')).toBeNull();
  expect(readPageState()).toMatchObject({ draft: '', attachments: [], queue: [], sessionId: null });
});

it('restores a refused queue entry for editing with its attachment without resending it', async () => {
  const request = mountChat(true, false);
  await act(async () => { window.showLoading?.(false); });
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(target('.message-queue-item .codicon-edit'));
  expect(target('.input-editable').innerText).toBe('next');
  expect(screen.getByAltText('p.png')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(1);
  expect(readPageState()).toMatchObject({ draft: 'next', attachments: [file], queue: [] });
});

it('keeps the next draft when an active turn acquires its first native session ID', () => {
  mountChat(true, true, null);
  checkDraft();
  act(() => window.setSessionId?.('native'));
  checkDraft();
  expect(readPageState()).toMatchObject({ sessionId: 'native', draft: 'draft P', attachments: [file] });
});

it('keeps the first edit to a recovered draft when opening history before the debounce fires', () => {
  mountChat();
  const input = target('.input-editable');
  input.focus();
  input.innerText = 'edited draft';
  fireEvent.input(input);
  input.blur();
  fireEvent.click(target('.header .codicon-history'));
  fireEvent.click(target('.back-button'));
  expect(target('.input-editable').innerText).toBe('edited draft');
  expect(readPageState().draft).toBe('edited draft');
});

it('does not replay a pending editor debounce into an accepted new session', async () => {
  vi.useFakeTimers();
  try {
    const request = mountChat(false, false);
    request.mockReset().mockResolvedValue(true);
    const input = target('.input-editable');
    input.focus();
    input.innerText = 'old binding';
    fireEvent.input(input);
    await act(async () => { fireEvent.click(target('.header .codicon-plus')); });
    expect(request).toHaveBeenCalledTimes(1);
    act(() => { vi.advanceTimersByTime(200); });
    expect(target('.input-editable').innerText).toBe('');
    expect(readPageState().draft).toBe('');
  } finally {
    vi.useRealTimers();
  }
});

it('consumes an accepted submission while the editor is unmounted in history', async () => {
  const request = mountChat();
  let accept: (value: boolean) => void = () => {};
  request.mockReset().mockReturnValue(new Promise<boolean>(resolve => { accept = resolve; }));
  act(() => { document.dispatchEvent(new Event('ideaSend')); });
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(target('.header .codicon-history'));
  await act(async () => { accept(true); });
  fireEvent.click(target('.back-button'));
  expect(target('.input-editable').innerText).toBe('');
  expect(readPageState()).toMatchObject({ draft: '', attachments: [], messages: [{ content: 'draft P' }] });
});

it('consumes only submitted attachments after remounting the editor before acceptance', async () => {
  const request = mountChat();
  let accept: (value: boolean) => void = () => {};
  request.mockReset().mockReturnValue(new Promise<boolean>(resolve => { accept = resolve; }));
  act(() => { document.dispatchEvent(new Event('ideaSend')); });
  fireEvent.click(target('.header .codicon-history'));
  fireEvent.click(target('.back-button'));
  const editor = target('.input-editable');
  editor.focus();
  editor.innerText = 'new edit';
  fireEvent.input(editor);
  await act(async () => { accept(true); });
  editor.blur();
  expect(editor.innerText).toBe('new edit');
  expect(readPageState().attachments).toEqual([]);
});

it('resets the entire visible workspace before accepting a new send without stale file context', async () => {
  const request = mountChat(true);
  request.mockReset().mockResolvedValue(true);
  act(() => {
    window.updateAutoOpenFileEnabled?.('{"autoOpenFileEnabled":true}');
    window.addSelectionInfo?.('@old.ts#L1-3');
    window.setHistoryData?.({
      success: true, sessions: [{ sessionId: 'other', provider: 'claude', title: 'old history', messageCount: 2 }],
    });
    window.onStreamStart?.();
    window.onContentDelta?.('old answer');
    window.dispatchEvent(new Event('ccgui-workspace-changed'));
  });
  expect(window.__sessionTransitioning).toBe(false);
  expect(request).not.toHaveBeenCalled();
  expect(readPageState()).toMatchObject({ sessionId: null, title: null, draft: '', attachments: [], queue: [], messages: [], loading: false });
  expect(target('.input-editable').innerText).toBe('');
  fireEvent.click(target('.header .codicon-history'));
  expect(screen.queryByText('old history')).toBeNull();
  fireEvent.click(target('.back-button'));
  const input = target('.input-editable');
  input.focus();
  input.innerText = 'new workspace';
  fireEvent.input(input);
  await act(async () => { document.dispatchEvent(new Event('ideaSend')); });
  expect(request).toHaveBeenCalledTimes(1);
  expect(request.mock.calls[0][0]).not.toContain('old.ts');
  expect(request.mock.calls[0][0]).not.toContain('sessionId');
});

it('shows identical errors on immediate retries and holds loading until each terminal event', async () => {
  const request = mountChat(false, false);
  request.mockReset().mockResolvedValue(true);
  for (let attempt = 1; attempt <= 2; attempt++) {
    const input = target('.input-editable');
    input.focus();
    input.innerText = 'retry';
    fireEvent.input(input);
    await act(async () => { document.dispatchEvent(new Event('ideaSend')); });
    expect(request).toHaveBeenCalledTimes(attempt);
    act(() => { window.onStreamStart?.(); });
    act(() => { window.onSendError?.('same failure'); });
    expect(readPageState().loading).toBe(true);
    act(() => { window.onStreamEnd?.(); });
    expect(readPageState().loading).toBe(false);
    expect(readPageState().messages).toEqual(Array.from({ length: attempt }, () => [
      expect.objectContaining({ type: 'user', content: 'retry' }),
      expect.objectContaining({ type: 'error', content: 'same failure' }),
    ]).flat());
  }
});

it('keeps a structural message delivered between the error and terminal event on the assistant', async () => {
  const request = mountChat();
  request.mockReset().mockResolvedValue(true);
  await act(async () => { document.dispatchEvent(new Event('ideaSend')); });
  act(() => { window.onStreamStart?.(); });
  act(() => { window.onSendError?.('turn failed'); });
  expect(readPageState().messages).toMatchObject([{ type: 'user' }]);
  const turn = { type: 'assistant', message: { content: [{ type: 'text', text: 'last block' }] } };
  act(() => { window.onTurnMessages?.(JSON.stringify([turn])); });
  act(() => { window.onStreamEnd?.(); });
  expect(readPageState().messages).toMatchObject([
    { type: 'user' }, { type: 'assistant', raw: turn }, { type: 'error', content: 'turn failed' },
  ]);
});

it.each(['same frame', 'next frame'])('commits fast Claude output before the first paint (%s as send acceptance)', async phase => {
  const request = mountChat(false, false, null);
  request.mockReset().mockResolvedValue(true);
  const input = target('.input-editable');
  input.focus();
  input.innerText = 'quick';
  fireEvent.input(input);
  const submit = () => { document.dispatchEvent(new Event('ideaSend')); };
  const text = 'Claude 离线回复 test';
  const deliver = () => {
    window.onStreamStart?.();
    window.onMessage?.(JSON.stringify({ type: 'system', subtype: 'init', session_id: 's', model: 'fable' }));
    window.setSessionId?.('s');
    window.onContentDelta?.(text);
    // Raw usage_data has no consumer in the VS Code UI. The host separately
    // calculates and delivers the display metrics via onUsageUpdate.
    if ('onUsage' in window && typeof window.onUsage === 'function') {
      window.onUsage(JSON.stringify({ input_tokens: 21, output_tokens: 8 }));
    }
    window.onMessage?.(JSON.stringify({ type: 'result', subtype: 'success', session_id: 's', is_error: false, result: text }));
    window.onStreamEnd?.();
  };
  if (phase === 'same frame') {
    await act(async () => {
      submit();
      // Settle the bridge_result and its acceptance continuation in this React batch.
      await request.mock.results[0].value;
      await Promise.resolve();
      deliver();
    });
  } else {
    await act(async () => { submit(); });
    act(deliver);
  }
  expect(readPageState()).toMatchObject({
    sessionId: 's', loading: false, messages: [
      { type: 'user', content: 'quick' },
      { type: 'assistant', content: text, isStreaming: false },
    ],
  });
  expect(screen.getByText(text)).toBeTruthy();
});

const approvals = [
  { show: 'showPermissionDialog', close: 'forceClosePermissionDialog' },
  { show: 'showAskUserQuestionDialog', close: 'forceCloseAskUserQuestionDialog' },
  { show: 'showPlanApprovalDialog', close: 'forceClosePlanApprovalDialog' },
] as const;

it.each(approvals)('pauses the stream watchdog during $show and resumes it after the exact close', ({ show, close }) => {
  vi.useFakeTimers();
  try {
    mountChat(false, false);
    const payload = {
      channelId: 'C', requestId: 'C', toolName: 'test', inputs: {}, plan: 'test',
      questions: [{ question: 'Pick one', options: ['Red', 'Blue'] }],
      dialogToken: 'active', deadlineMs: Date.now() + 300_000,
    };
    act(() => {
      window.showLoading?.(true);
      window.onStreamStart?.();
      window[show]?.(JSON.stringify(payload));
      window[close]?.('C', 'other');
    });
    act(() => { vi.advanceTimersByTime(200_000); });
    expect(window.sendToJava).not.toHaveBeenCalledWith('interrupt_session:');
    expect(readPageState().loading).toBe(true);
    act(() => window[close]?.('C', 'active'));
    act(() => { vi.advanceTimersByTime(179_000); });
    expect(window.sendToJava).not.toHaveBeenCalledWith('interrupt_session:');
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(window.sendToJava).toHaveBeenCalledWith('interrupt_session:');
  } finally {
    vi.useRealTimers();
  }
});

it('does not allow a lost approval close to suspend the watchdog beyond the absolute deadline', () => {
  vi.useFakeTimers();
  try {
    mountChat(false, false);
    act(() => {
      window.onStreamStart?.();
      window.showPermissionDialog?.(JSON.stringify({
        channelId: 'C', toolName: 'test', inputs: {}, dialogToken: 'active', deadlineMs: Date.now() + 300_000,
      }));
    });
    act(() => { vi.advanceTimersByTime(300_000); });
    expect(window.sendToJava).not.toHaveBeenCalledWith('interrupt_session:');
    act(() => { vi.advanceTimersByTime(180_000); });
    expect(window.sendToJava).toHaveBeenCalledWith('interrupt_session:');
  } finally {
    vi.useRealTimers();
  }
});
