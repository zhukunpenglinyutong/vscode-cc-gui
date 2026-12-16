import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readClaudeModelMapping } from '../../../utils/claudeModelMapping';
import { useProviderManagement } from './useProviderManagement';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const old = { id: 'old', name: 'Old', isActive: true, settingsConfig: { env: { ANTHROPIC_MODEL: 'old-model' } } };
const next = { id: 'next', name: 'Next', settingsConfig: { env: { ANTHROPIC_MODEL: 'next-model' } } };
function reply(requestId: string, success: boolean) {
  const content = JSON.stringify({ requestId, success, error: 'Write conflict' });
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'provider_write_result', content } })); });
}
beforeEach(() => { window.sendToJava = vi.fn(); });
afterEach(() => { localStorage.clear(); vi.useRealTimers(); });
it('keeps the active model on failure, ignoring unrelated and duplicate replies', () => {
  const onError = vi.fn();
  const { result } = renderHook(() => useProviderManagement({ onError }));
  act(() => result.current.updateProviders([old, next]));
  act(() => result.current.handleSwitchProvider('next'));
  expect(readClaudeModelMapping().main).toBe('old-model');
  const request = JSON.parse(vi.mocked(window.sendToJava!).mock.calls[0][0].split('switch_provider:')[1]);
  expect(request.requestId).toBeTruthy();
  reply('other', true);
  expect(result.current.loading).toBe(true);
  reply(request.requestId, false);
  expect(result.current.loading).toBe(false);
  expect(onError).toHaveBeenCalledOnce();
  reply(request.requestId, true);
  expect(readClaudeModelMapping().main).toBe('old-model');
});
it('submits a single active provider update and closes only after confirmation', () => {
  vi.useFakeTimers();
  const onSuccess = vi.fn();
  const { result } = renderHook(() => useProviderManagement({ onSuccess }));
  act(() => result.current.handleEditProvider(old));
  act(() => { result.current.handleSaveProvider({ providerName: 'Updated', remark: '', apiKey: '', apiUrl: '', jsonConfig: JSON.stringify(next.settingsConfig) }); });
  act(() => vi.advanceTimersByTime(500));
  expect(window.sendToJava).toHaveBeenCalledTimes(1);
  expect(onSuccess).not.toHaveBeenCalled();
  expect(result.current.providerDialog.isOpen).toBe(true);
  const request = JSON.parse(vi.mocked(window.sendToJava!).mock.calls[0][0].split('update_provider:')[1]);
  reply(request.requestId, true);
  expect(onSuccess).toHaveBeenCalledOnce();
  expect(result.current.providerDialog.isOpen).toBe(false);
});

it('refreshes the model mapping once for a matching list and active provider update', () => {
  const { result } = renderHook(() => useProviderManagement());
  const listener = vi.fn();
  window.addEventListener('localStorageChange', listener);
  try {
    act(() => {
      result.current.updateProviders([old, next]);
      result.current.updateActiveProvider(old);
    });
    expect(listener).toHaveBeenCalledOnce();
    expect(readClaudeModelMapping().main).toBe('old-model');
  } finally {
    window.removeEventListener('localStorageChange', listener);
  }
});
