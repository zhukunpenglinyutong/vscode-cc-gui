import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../i18n/config';
import { sendBridgeEvent } from '../utils/bridge';
import { useModelProviderState } from './useModelProviderState';

vi.mock('../utils/bridge', () => ({ sendBridgeEvent: vi.fn() }));

const addToast = vi.fn();
const send = vi.fn<(payload: string) => Promise<boolean>>();

beforeEach(() => {
  vi.clearAllMocks();
  send.mockResolvedValue(true);
  window.__ccguiPageState = { getState: vi.fn(), setState: vi.fn() };
  window.__ccguiRequest = send;
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  delete window.__ccguiRequest;
  delete window.__ccguiPageState;
  delete window.__INITIAL_TAB_PROVIDER__;
  delete window.__INITIAL_TAB_MODEL__;
  delete window.__CCGUI_PAGE_CONTEXT_READY__;
  delete window.sendToJava;
});

it('uses the VS Code workspace immediately and never echoes a shared tab snapshot', () => {
  vi.useFakeTimers();
  const saved = JSON.stringify({ provider: 'claude', codexPermissionMode: 'bypassPermissions' });
  localStorage.setItem('model-selection-state', saved);
  window.__INITIAL_TAB_PROVIDER__ = ' codex ';
  window.__INITIAL_TAB_MODEL__ = 'workspace-model';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  window.sendToJava = vi.fn();
  const providers: string[] = [];
  const { result } = renderHook(() => {
    const state = useModelProviderState({ t: i18n.t, addToast });
    providers.push(state.currentProvider);
    return state;
  });
  act(() => vi.advanceTimersByTime(5000));
  expect(providers[0]).toBe('codex');
  expect(result.current.selectedModel).toBe('workspace-model');
  expect(result.current.permissionMode).toBe('acceptEdits');
  expect(sendBridgeEvent).not.toHaveBeenCalledWith('set_provider', expect.anything());
  expect(localStorage.getItem('model-selection-state')).toBe(saved);
});

it.each(['gemini', 'claude'])('does not apply rejected or superseded %s modes', async provider => {
  window.__INITIAL_TAB_PROVIDER__ = provider;
  const { result } = renderHook(() => useModelProviderState({ t: i18n.t, addToast }));
  const slots = result.current.cliStateSetters;
  send.mockResolvedValueOnce(false);
  await act(async () => { result.current.handleModeSelect('plan'); });
  expect(result.current.permissionMode).toBe('default');
  expect(addToast).toHaveBeenCalledTimes(1);
  let settle: ((accepted: boolean) => void) | undefined;
  send.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  act(() => result.current.handleModeSelect('plan'));
  await act(async () => { result.current.handleModeSelect('acceptEdits'); });
  await act(async () => { settle?.(true); });
  expect(result.current.permissionMode).toBe('acceptEdits');
  expect(result.current.cliStateSetters).toBe(slots);
});
