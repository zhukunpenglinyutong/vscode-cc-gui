import { act, renderHook } from '@testing-library/react';
import { sent } from './testPage';
import { useOmpProvider } from '../webview/src/hooks/providers/useOmpProvider';

it('shows only the confirmed OMP option for this binding', async () => {
  const failed = vi.fn();
  const { result } = renderHook(() => useOmpProvider(failed));
  const pending = Promise.withResolvers<boolean>();
  sent.mockReturnValueOnce(pending.promise);
  act(() => result.current.handleOmpApprovalModeChange('yolo'));
  expect(result.current.ompApprovalMode).toBe('default');
  await act(async () => result.current.handleOmpApprovalModeChange('always-ask'));
  await act(async () => pending.resolve(true));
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
