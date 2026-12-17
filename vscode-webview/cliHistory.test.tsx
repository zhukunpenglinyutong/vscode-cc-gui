import { act, renderHook } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import { Providers, sent } from './testPage';
import { isRecord } from './pageState';
import { useAppChatController } from '../webview/src/useAppChatController';
import { useModelProviderState } from '../webview/src/hooks/useModelProviderState';
import { useSession } from '../webview/src/contexts/SessionContext';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import { useHistorySessions } from '../webview/src/components/history/useHistorySessions';
import { commitPendingSessionTransition } from '../webview/src/utils/sessionTransitionState';

afterEach(() => { delete window.__ccguiCliModes; });

async function mount() {
  const applyHistoryModel = vi.fn();
  window.__ccguiCliModes = { pi: ['default'] };
  const send = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = send;
  const view = renderHook(() => {
    const { t } = useTranslation();
    const model = useModelProviderState({ t, addToast: vi.fn() });
    const controller = useAppChatController({
      model: { ...model, currentSdkInstalled: true, sdkStatusLoading: false },
      applyHistoryModel, setPermissionDialogTimeoutSeconds: vi.fn(),
    });
    const session = useSession();
    const counts = useHistorySessions(session.historyData, '', false, '', 'recent');
    return { controller, session, ui: useUIState(), counts };
  }, { wrapper: Providers });
  await act(async () => {});
  act(() => window.applyBackendTabState?.(JSON.stringify({provider:'pi',model:'live',permissionMode:'default'})));
  const current = () => view.result.current;
  return { current, applyHistoryModel, send };
}

function requestId() {
  const name = 'load_history_data:';
  const line = sent.mock.calls.filter(([line]) => line.startsWith(name)).at(-1)?.[0];
  if (!line) throw new Error('missing confirmed history request');
  const data: unknown = JSON.parse(line.slice(name.length));
  if (!isRecord(data) || data.provider !== 'pi' || typeof data.requestId !== 'string') throw new Error('bad request');
  return data.requestId;
}

function publish(cliRequestId: string, provider = 'pi') {
  act(() => window.setHistoryData?.({ provider, cliRequestId, success: true, listId: 'listed',
    sessions: [{ sessionId: 'older', provider, title: 'old', messageCount: 4 }] }));
}

it('preserves the live CLI model on same-session clicks and trusts only a fresh snapshot after a switch', async () => {
  const { current, applyHistoryModel, send } = await mount();
  act(() => current().session.setCurrentSessionId('live'));
  act(() => current().controller.loadHistorySession('live', 'pi', 'stale'));
  expect(applyHistoryModel).toHaveBeenCalledTimes(0);
  act(() => current().controller.loadHistorySession('older', 'pi', 'stale'));
  const load = send.mock.calls.filter(([line]) => line.startsWith('load_session:')).at(-1)?.[0];
  expect(load).toContain('"sessionId":"older"');
  expect(load?.includes('stale')).toBe(false);
  act(() => { expect(commitPendingSessionTransition(window.__sessionTransitionToken ?? undefined)).toBe(true); });
  expect(current().session.currentSessionId).toBe('older');
  expect(applyHistoryModel).toHaveBeenCalledTimes(0);
});

it('reports a rejected or timed-out history request and refuses late, duplicate or cross-provider data', async () => {
  const { current } = await mount();
  sent.mockResolvedValueOnce(false);
  await act(async () => current().ui.setCurrentView('history'));
  const stale = requestId();
  expect(current().session.historyData).toMatchObject({provider:'pi',success:false});
  publish(stale);
  expect(current().session.historyData?.success).toBe(false);
  let finish: ((ok: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  act(() => { window.dispatchEvent(new Event('ccgui-refresh-history')); });
  const id = requestId();
  expect(id === stale).toBe(false);
  publish(stale);
  publish(id,'grok');
  expect(current().session.historyData).toBeNull();
  publish(id);
  await act(async () => finish?.(true));
  const snapshot = current().session.historyData;
  expect(snapshot?.success).toBe(true);
  expect(current().counts).toMatchObject({count:1,total:4});
  publish(id);
  expect(current().session.historyData).toBe(snapshot);
});

it('refreshes a rebound history view and retires requests after leaving it', async () => {
  const { current } = await mount();
  const receipts: Array<(ok: boolean) => void> = [];
  sent.mockImplementation(() => new Promise(resolve => receipts.push(resolve)));
  act(() => current().ui.setCurrentView('history'));
  const stale = requestId();
  window.__ccguiBinding = 2;
  act(() => { window.dispatchEvent(new Event('ccgui-binding')); });
  const next = requestId();
  expect(next === stale).toBe(false);
  publish(stale);
  expect(current().session.historyData).toBeNull();
  act(() => current().ui.setCurrentView('chat'));
  publish(next);
  await act(async () => { for (const receipt of receipts) receipt(false); });
  expect(current().session.historyData).toBeNull();
});
