import { act, renderHook, waitFor } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import { Providers, sent } from './testPage';
import { useModelProviderState } from '../webview/src/hooks/useModelProviderState';
import { useAppChatController } from '../webview/src/useAppChatController';
import { useSessionSuppliers } from '../webview/src/hooks/useSessionSuppliers';
import { useOmpProvider } from '../webview/src/hooks/providers/useOmpProvider';
import { BRIDGE_READY_EVENT } from '../webview/src/utils/bridgeStartup';
import { isRecord } from './pageState';

afterEach(() => {
  delete window.__ccguiCliModes;
});

function renderSession() {
  return renderHook(() => {
    const model = useModelProviderState({ addToast: vi.fn(), t: useTranslation().t });
    useAppChatController({ model, applyHistoryModel: vi.fn(), setPermissionDialogTimeoutSeconds: vi.fn() });
    return model;
  }, { wrapper: Providers });
}

it.each(['gemini', 'codex'])('ignores a late Claude permission when switching to %s', async provider => {
  window.__ccguiCliModes = { gemini: ['default', 'plan', 'bypassPermissions'] };
  const { result } = renderSession();
  await act(async () => {});
  act(() => window.applyBackendTabState?.(JSON.stringify({ provider: 'claude', permissionMode: 'bypassPermissions' })));
  const permissionMode = provider === 'codex' ? 'acceptEdits' : 'plan';
  act(() => window.applyBackendTabState?.(JSON.stringify({ provider, permissionMode })));
  act(() => window.onModeReceived?.('bypassPermissions', 'claude'));
  expect(result.current).toMatchObject({ currentProvider: provider, permissionMode, claudePermissionMode: 'bypassPermissions' });
  expect(sent.mock.calls.some(([line]) => line.startsWith('set_mode:'))).toBe(false);
});

it('restores the DSH preset but rejects modes unavailable in this host', async () => {
  window.__ccguiCliModes = { dsh: ['default'] };
  const { result } = renderSession();
  await act(async () => {});
  act(() => window.applyBackendTabState?.(JSON.stringify({
    provider: 'dsh', model: 'test', dshPreset: 'code', permissionMode: 'bypassPermissions',
  })));
  expect(result.current).toMatchObject({
    currentProvider: 'dsh', dshPreset: 'code', selectedModel: 'test', permissionMode: 'default',
  });
});

it('keeps an acknowledged OMP mode through a late startup reply only until the binding changes', async () => {
  const { result } = renderHook(() => useOmpProvider());
  await act(async () => result.current.handleOmpApprovalModeChange('always-ask'));
  act(() => window.onOmpApprovalModeReceived?.('default'));
  expect(result.current.ompApprovalMode).toBe('always-ask');
  act(() => {
    window.__ccguiBinding = 2;
    window.dispatchEvent(new Event('ccgui-binding'));
  });
  expect(result.current.ompApprovalMode).toBeUndefined();
  act(() => window.onOmpApprovalModeReceived?.('write'));
  expect(result.current.ompApprovalMode).toBe('write');
});

it.each(['claude', 'codex'])('requires a matching prior %s supplier token when the host rotates the binding', async provider => {
  const outgoing = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = outgoing;
  const { result } = renderHook(() => useSessionSuppliers(provider, false), { wrapper: Providers });
  const reply = (bindingToken: string, supplierId: string, previousBindingToken?: string) => {
    const line = outgoing.mock.calls.filter(([text]) => text.includes('session_supplier')).at(-1)?.[0] ?? '';
    const request: unknown = JSON.parse(line.slice(line.indexOf(':') + 1));
    if (!isRecord(request)) throw new Error('Missing supplier request');
    const suppliers = ['one', 'two'].map(id => ({ id, name: id, available: true }));
    act(() => window.onSessionSuppliers?.(JSON.stringify({
      ...request, sessionId: null, suppliers, bindingToken, previousBindingToken, supplierId,
    })));
  };
  await waitFor(() => expect(outgoing).toHaveBeenCalledWith(expect.stringMatching(/^get_session_suppliers:/)));
  reply('before', 'one');
  let accepted: Promise<boolean> | undefined;
  act(() => { accepted = result.current.selectSupplier('two'); });
  reply('next', 'two', 'different');
  expect(await accepted).toBe(false);
  expect(result.current.supplierId).toBe('one');
  act(() => { accepted = result.current.selectSupplier('two'); });
  reply('next', 'two', 'before');
  expect(await accepted).toBe(true);
  expect(result.current).toMatchObject({ supplierId: 'two', bindingToken: 'next' });
});

it('cancels a pending supplier read on pagehide and ignores later focus and bridge events', async () => {
  const outgoing = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = outgoing;
  renderHook(() => useSessionSuppliers('codex', false), { wrapper: Providers });
  await waitFor(() => expect(outgoing).toHaveBeenCalledWith(expect.stringMatching(/^get_session_suppliers:/)));
  act(() => window.dispatchEvent(new Event('pagehide')));
  expect(window.onSessionSuppliers).toBeUndefined();
  outgoing.mockClear();
  act(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event(BRIDGE_READY_EVENT));
  });
  expect(outgoing.mock.calls.some(([line]) => line.startsWith('get_session_suppliers:'))).toBe(false);
});
