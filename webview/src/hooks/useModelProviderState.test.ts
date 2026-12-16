import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { createInstance } from 'i18next';
import { useModelProviderState } from './useModelProviderState';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const t = await createInstance().init({ lng: 'en', resources: {} });

beforeEach(() => { window.sendToJava = vi.fn(); });

function reply(requestId: string, success: boolean) {
  const content = JSON.stringify({ requestId, success, error: 'Write conflict' });
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'provider_write_result', content } })); });
}

it('updates managed provider thinking only after a matching success', () => {
  const addToast = vi.fn();
  const { result } = renderHook(() => useModelProviderState({ addToast, t }));
  const provider = { id: 'old', name: 'Old', settingsConfig: { alwaysThinkingEnabled: true } };
  act(() => result.current.setActiveProviderConfig(provider));
  act(() => result.current.handleToggleThinking(false));
  const request = () => {
    const command = vi.mocked(window.sendToJava!).mock.calls.map(([event]) => event).filter(event => event.startsWith('update_provider:')).at(-1);
    return JSON.parse(command!.slice('update_provider:'.length));
  };
  expect(result.current.activeProviderConfig).toEqual(provider);
  expect(result.current.claudeSettingsAlwaysThinkingEnabled).toBe(true);
  const first = request();
  expect(first.requestId).toBeTruthy();
  reply('other', true);
  expect(addToast).not.toHaveBeenCalled();
  reply(first.requestId, false);
  expect(addToast).toHaveBeenLastCalledWith('Write conflict', 'error');
  expect(result.current.activeProviderConfig).toEqual(provider);
  act(() => result.current.handleToggleThinking(false));
  reply(request().requestId, true);
  expect(result.current.activeProviderConfig?.settingsConfig?.alwaysThinkingEnabled).toBe(false);
  expect(addToast).toHaveBeenLastCalledWith('toast.thinkingDisabled', 'success');
});
