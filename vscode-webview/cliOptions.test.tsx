import { act, renderHook } from '@testing-library/react';
import { sent } from './testPage';
import { useOmpProvider } from '../webview/src/hooks/providers/useOmpProvider';

it('shows only the confirmed OMP option for this binding', async () => {
  const failed = vi.fn();
  const { result } = renderHook(() => useOmpProvider(failed));
  expect(result.current.ompApprovalMode).toBeUndefined();
  act(() => window.onOmpApprovalModeReceived?.('default'));
  let resolve: (value: boolean) => void = () => {};
  sent.mockReturnValueOnce(new Promise<boolean>(done => { resolve = done; }));
  act(() => result.current.handleOmpApprovalModeChange('yolo'));
  expect(result.current.ompApprovalMode).toBe('default');
  await act(async () => result.current.handleOmpApprovalModeChange('always-ask'));
  await act(async () => resolve(true));
  expect(result.current.ompApprovalMode).toBe('always-ask');
  sent.mockResolvedValueOnce(false);
  await act(async () => result.current.handleOmpApprovalModeChange('write'));
  expect(failed).toHaveBeenCalledOnce();
  expect(result.current.ompApprovalMode).toBe('always-ask');
  await act(async () => {
    result.current.handleOmpApprovalModeChange('yolo');
    window.__ccguiBinding = 2;
  });
  expect(result.current.ompApprovalMode).toBe('always-ask');
});

it('restores the last confirmed agy idle window on a rejected save', async () => {
  const { default: Card } = await import('../webview/src/components/settings/CliSection/GeminiIdleReapCard');
  const { render, fireEvent } = await import('@testing-library/react');
  const view = render(<Card />);
  const input = view.getByRole('spinbutton');
  if (!(input instanceof HTMLInputElement)) throw new Error('no idle input');
  act(() => window.updateGeminiIdleReapMinutes?.('{"geminiIdleReapMinutes":30}'));
  expect(input.value).toBe('30');
  sent.mockResolvedValueOnce(false);
  fireEvent.change(input,{target:{value:'0'}});
  await act(async () => { fireEvent.blur(input); });
  expect(sent).toHaveBeenCalledWith('set_gemini_idle_reap_minutes:{"geminiIdleReapMinutes":0}');
  expect(input.value).toBe('30');
  expect(view.getByRole('alert')).toBeTruthy();
});
