import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';
import { setCliProviderHidden } from '../webview/src/utils/cliProviderVisibility';
import { __resetCliModelsCacheForTests, useCliModels } from '../webview/src/hooks/providers/useCliModels';
import { isRecord } from './pageState';

afterEach(() => {
  delete window.__ccguiCliModes;
  act(() => __resetCliModelsCacheForTests());
  vi.useRealTimers();
});

const outgoing = vi.fn<(message: string) => boolean>();
beforeEach(() => { window.sendToJava = outgoing.mockReset().mockReturnValue(true); });

function request() {
  const line = outgoing.mock.calls.filter(([message]) => message.startsWith('get_cli_models:')).at(-1)?.[0];
  if (!line) throw new Error('no catalog request');
  const payload: unknown = JSON.parse(line.slice('get_cli_models:'.length));
  if (!isRecord(payload) || typeof payload.requestId !== 'string') throw new Error('missing catalog request id');
  return { provider: payload.provider, requestId: payload.requestId };
}

it('opens the welcome logo picker with the host list and switches only on an accepted transition', async () => {
  window.__ccguiCliModes = { grok: ['default'], zcode: ['default'] };
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  const trigger = view.container.querySelector('.messages-container [aria-expanded]');
  if (!trigger) throw new Error('Missing interactive welcome logo');
  const current = () => view.container.querySelector('.button-area')?.getAttribute('data-provider');
  const menu = () => view.container.querySelector('.messages-container .provider-dropdown');
  const rows = () => Array.from(menu()?.querySelectorAll('[data-provider-id]') ?? []);
  const requests = () => outgoing.mock.calls.map(([line]) => line).filter(line => line.startsWith('create_new_session:'));
  fireEvent.click(trigger);
  expect(rows().map(row => row.getAttribute('data-provider-id'))).toEqual(['claude', 'codex', 'grok', 'zcode']);
  expect(menu()?.querySelector('.selected')).toBe(rows()[0]);
  fireEvent.click(rows()[0]);
  expect(menu()).toBeNull();
  expect(requests()).toHaveLength(0);
  fireEvent.click(trigger);
  fireEvent.click(rows()[2]);
  expect(menu()).toBeNull();
  expect(requests()).toHaveLength(1);
  expect(requests()[0]).toContain('"provider":"grok"');
  expect(current()).toBe('claude');
  act(() => window.sessionTransitionFailed?.('Unavailable', window.__sessionTransitionToken ?? undefined));
  expect(current()).toBe('claude');
  fireEvent.keyDown(trigger, { key: 'Enter' });
  fireEvent.keyDown(rows()[1], { key: 'Enter' });
  expect(requests()).toHaveLength(2);
  expect(requests()[1]).toContain('"provider":"codex"');
  const token = window.__sessionTransitionToken;
  if (!token) throw new Error('Missing transition token');
  act(() => {
    window.sessionTransitionStarted?.('', '', token);
    window.clearMessages?.(10, token);
    window.setSessionId?.('', token);
    window.historyLoadComplete?.(0, token);
    window.applyBackendTabState?.(JSON.stringify({ provider: 'codex', permissionMode: 'default' }));
  });
  expect(current()).toBe('codex');
  fireEvent.click(trigger);
  expect(menu()?.querySelector('.selected')).toBe(rows()[1]);
  fireEvent.keyDown(trigger, { key: 'Escape' });
  expect(menu()).toBeNull();
  expect(requests()).toHaveLength(2);
});

it('applies CLI visibility in both host pickers without changing the active provider', async () => {
  window.__ccguiCliModes = { grok: ['default'] };
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  const toolbar = view.container.querySelector('button.provider-compact');
  const welcome = view.container.querySelector('.messages-container [aria-expanded]');
  if (!toolbar || !welcome) throw new Error('Missing provider pickers');
  const rows = () => Array.from(view.container.querySelectorAll('.provider-dropdown [data-provider-id]'),
    row => row.getAttribute('data-provider-id'));
  fireEvent.click(toolbar);
  act(() => setCliProviderHidden('codex', true));
  expect(rows()).toEqual(['claude', 'grok']);
  fireEvent.click(toolbar);
  fireEvent.click(welcome);
  expect(rows()).toEqual(['claude', 'grok']);
  act(() => setCliProviderHidden('codex', false));
  expect(rows()).toEqual(['claude', 'codex', 'grok']);
  expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('codex');
  expect(outgoing.mock.calls.some(([line]) => line.startsWith('create_new_session:'))).toBe(false);
});

it('uses the host CLI list and restores Grok without reissuing a provider transition', async () => {
  window.__ccguiCliModes = { grok:['default','acceptEdits'], zcode:['default'] };
  const view = render(<App />, {wrapper: Providers});
  await act(async () => {});
  const button = view.container.querySelector('button.provider-compact');
  if (!button) throw new Error('missing provider menu');
  fireEvent.click(button);
  const rows = Array.from(document.querySelectorAll('[role="menuitemradio"]'));
  expect(rows.map(row => row.getAttribute('data-provider-id'))).toEqual(['claude','codex','grok','zcode']);
  fireEvent.click(button);
  act(() => window.applyBackendTabState?.(JSON.stringify({provider:'grok',model:'grok-4.6',permissionMode:'default'})));
  await waitFor(() => expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('grok'));
  expect(request()).toEqual({ provider: 'grok', requestId: expect.stringMatching(/^models-[\w-]+$/) });
  expect(sent.mock.calls.some(([event]) => event.startsWith('create_new_session'))).toBe(false);
  act(() => window.applyBackendTabState?.(JSON.stringify({provider:'kimi',model:'bad'})));
  expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('grok');
});

it('keeps the latest CLI catalog after timeout, retry, late failures and binding changes', async () => {
  vi.useFakeTimers();
  const respond = (data: object) => act(() => window.setCliModels?.(JSON.stringify(data)));
  const { result } = renderHook(() => useCliModels('grok', 'session'));
  const first = request();
  act(() => vi.advanceTimersByTime(16_000));
  expect(result.current.cliModelsError).toBe('timeout');
  act(() => result.current.refreshCliModels('grok'));
  const retry = request();
  expect(retry.requestId === first.requestId).toBe(false);
  respond({ ...first, success: false });
  respond({ ...retry, provider: 'zcode', success: true, models: [{id:'wrong'}] });
  respond({ provider: 'grok', success: false });
  expect(result.current.cliModelsLoading).toBe(true);
  respond({ ...retry, success: true, models: [{id:'new'}], defaultModel: 'new' });
  respond({ ...first, success: false });
  respond({ ...retry, success: false });
  expect(result.current.cliModelsError).toBeNull();
  expect(result.current.cliModels[0].id).toBe('new');
  expect(result.current.cliDefaultModel).toBe('new');
  act(() => result.current.refreshCliModels('grok'));
  const previous = request();
  window.__ccguiBinding = 2;
  await act(async () => { window.dispatchEvent(new Event('ccgui-binding')); });
  respond({ ...previous, success: true, models: [{id:'stale'}] });
  expect(result.current.cliModels[0].id).toBe('new');
  act(() => { window.dispatchEvent(new CustomEvent('ccgui-cli-state', { detail: { provider: 'grok' } })); });
  const current = request();
  expect(current.requestId === previous.requestId).toBe(false);
  respond({ ...current, success: true, models: [{id:'current'}] });
  expect(result.current.cliModels[0].id).toBe('current');
});
