import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';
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
