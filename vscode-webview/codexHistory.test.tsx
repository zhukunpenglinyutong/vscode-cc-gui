import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import { Providers } from './testPage';
import { useAppChatController } from '../webview/src/useAppChatController';
import { useModelProviderState } from '../webview/src/hooks/useModelProviderState';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import { useSession } from '../webview/src/contexts/SessionContext';
import SubagentList from '../webview/src/components/StatusPanel/SubagentList';

async function mount() {
  const send = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = send;
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const view = renderHook(() => {
    const { t } = useTranslation();
    const model = useModelProviderState({ t, addToast: vi.fn() });
    const controller = useAppChatController({
      model: { ...model, currentProvider: 'codex', currentSdkInstalled: true, sdkStatusLoading: false },
      applyHistoryModel: vi.fn(), setPermissionDialogTimeoutSeconds: vi.fn(),
    });
    return { controller, session: useSession(), ui: useUIState() };
  }, { wrapper: Providers });
  const request = (name: string) => {
    const line = send.mock.calls.map(([line]) => line).filter(line => line.startsWith(name + ':')).at(-1);
    return line && JSON.parse(line.slice(name.length + 1));
  };
  const deliver = (requestType: string, data: Record<string, unknown>) => act(() =>
    window.onCodexNativeData?.(JSON.stringify({ requestType, requestId: request(requestType)?.requestId, ...data })));
  await act(async () => {});
  act(() => view.result.current.ui.setCurrentView('history'));
  return { view, request, deliver };
}

it('uses native request ownership for empty pages, archives, counts and the selected thread transition', async () => {
  const { view, request, deliver } = await mount();
  const list = 'codex_native_list_threads';
  const next = 'codex_native_list_threads_page';
  const count = 'codex_native_count_thread_messages';
  const history = () => view.result.current.session.historyData;
  await waitFor(() => expect(request(list)?.requestId).toBeTruthy());
  deliver(list, { requestId: 'stale', data: [{ id: 'wrong' }] });
  expect(history()).toBeNull();
  deliver(list, { nextCursor: 'keep-going', data: [] });
  expect(history()).toMatchObject({ sessions: [], partial: true, cursor: 'keep-going' });
  act(() => window.loadCodexHistoryPage?.('keep-going'));
  expect(request(next)?.cursor).toBe('keep-going');
  deliver(next, { error: 'read failed' });
  expect(history()).toMatchObject({ sessions: [], cursor: 'keep-going', pageStatus: 'error' });
  act(() => window.loadCodexHistoryPage?.('keep-going'));
  deliver(next, { data: [{ id: 'archive', name: 'Archived thread', archived: true }] });
  expect(request(count)?.threadId).toBe('archive');
  deliver(count, { threadId: 'archive', messageCount: 3 });
  expect(history()).toMatchObject({ total: 3, sessions: [{ sessionId: 'archive', archived: true }] });
  deliver(list, { data: [{ id: 'duplicate' }] });
  expect(history()?.sessions?.[0].sessionId).toBe('archive');
  act(() => view.result.current.controller.loadHistorySession('archive', 'codex'));
  expect(request('load_session')).toMatchObject({ sessionId: 'archive', provider: 'codex' });
  expect(request('load_session').transitionToken).toBeTruthy();
  expect(request('send_message')).toBeUndefined();
});

it('requests an expanded native child by its root, agent and task identities', () => {
  const send = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = send;
  const view = render(<SubagentList currentProvider="codex" currentSessionId="parent" subagents={[{
    id: 'spawn', agentId: 'child', nativeTaskId: 'followup', type: 'Task',
    description: 'native summary', messageIndex: 0, status: 'completed',
  }]} />);
  fireEvent.click(view.getByRole('button'));
  const payload = send.mock.calls[0][0];
  expect(payload).toMatch(/^load_subagent_session:/);
  expect(JSON.parse(payload.slice(payload.indexOf(':') + 1))).toMatchObject({
    sessionId: 'parent', provider: 'codex', agentId: 'child', nativeTaskId: 'followup', toolUseId: 'spawn',
  });
});
