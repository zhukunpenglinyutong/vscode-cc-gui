import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import '../webview/src/i18n/config';
import { sent } from './testPage';
import { ModeSelect } from '../webview/src/components/ChatInputBox/selectors/ModeSelect';
import { useModelProviderState } from '../webview/src/hooks/useModelProviderState';
import { useFileUndo } from '../webview/src/hooks/useFileUndo';
import { useCodexWorkspaceDiff } from '../webview/src/hooks/useCodexWorkspaceDiff';
import type { FileChangeSummary } from '../webview/src/types/fileChanges';

const receive = (detail: unknown) => act(() => {
  window.dispatchEvent(new CustomEvent('codex-interaction-response', { detail: JSON.stringify(detail) }));
});
const rebind = () => act(() => {
  window.__ccguiBinding = 2;
  window.dispatchEvent(new Event('ccgui-binding'));
});
const request = (event: string) => {
  const line = sent.mock.calls.filter(([payload]) => payload.startsWith(event + ':')).at(-1)?.[0];
  if (!line) throw new Error('Missing outgoing ' + event);
  return JSON.parse(line.slice(event.length + 1));
};

it('sends the three independent controls and shows only confirmed Codex selections and runtime values', async () => {
  const view = render(<ModeSelect provider="codex" value="default" onChange={vi.fn()} />);
  act(() => { window.dispatchEvent(new Event('ccgui-approvals')); });
  const selects = view.getAllByRole('combobox');
  const change = async (index: number, value: string) => {
    await act(async () => { fireEvent.change(selects[index], { target: { value } }); });
  };
  await change(0, 'plan');
  await change(1, 'sandboxed-auto');
  await change(2, 'read-only');
  expect(sent.mock.calls.map(([line]) => line)).toEqual([
    'set_codex_collaboration_mode:plan', 'set_codex_approval_preset:sandboxed-auto',
    'set_codex_sandbox_selection:{"selection":"read-only","source":"user"}',
  ]);
  const values = () => Array.from(view.container.querySelectorAll('select')).map(select => select.value);
  expect(values()).toEqual(['default', 'request', 'workspace-write']);
  receive({ requestType: 'codex_mode_snapshot', selection: { permissionMode: 'plan', collaborationMode: 'plan',
    approvalPreset: 'sandboxed-auto', sandboxSelection: 'read-only', sandboxSource: 'user' },
    effective: { collaborationMode: 'plan', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'workspace-write' } });
  expect(values()).toEqual(['plan', 'sandboxed-auto', 'read-only']);
  expect(view.getByRole('status').textContent).toContain('workspace-write');
  rebind();
  expect(values()).toEqual(['default', 'request', 'workspace-write']);
});

it('keeps a rejected mode out of the next prompt and forgets in-flight state on binding change', async () => {
  const addToast = vi.fn();
  const model = renderHook(() => useModelProviderState({ addToast, t: useTranslation().t }));
  act(() => model.result.current.setCurrentProvider('codex'));
  sent.mockResolvedValueOnce(false);
  await act(async () => { model.result.current.handleModeSelect('bypassPermissions'); });
  expect(request('codex_update_settings').settings.sandboxSelection).toBe('danger-full-access');
  expect(model.result.current.permissionMode).toBe('default');
  expect(addToast).toHaveBeenCalledWith(expect.any(String), 'error');
  let settle: ((result: boolean) => void) | undefined;
  sent.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  act(() => model.result.current.handleModeSelect('plan'));
  expect(model.result.current.codexSettingsPending).toBe(true);
  const { settings, requestId } = request('codex_update_settings');
  receive({ selection: settings, requestId, requestType: 'codex_update_settings', revision: 1, applied: false });
  expect(model.result.current.permissionMode).toBe('plan');
  rebind();
  await act(async () => { settle?.(false); });
  expect(model.result.current.permissionMode).toBe('default');
  expect(model.result.current.codexSettingsPending).toBe(false);
  expect(addToast).toHaveBeenCalledTimes(1);
});

it('retains conflicting edits, ignores mismatched receipts and clears a missing response without retry', async () => {
  const files: FileChangeSummary[] = ['a', 'b'].map(filePath => ({
    filePath, fileName: filePath, status: 'M', additions: 1, deletions: 1, operations: [],
  }));
  const onUndoFiles = vi.fn();
  const undo = renderHook(() => useFileUndo({
    sessionId: 'thread', provider: 'codex', sessionIdRef: { current: 'thread' }, providerRef: { current: 'codex' },
    onUndoFiles, onUndoFile: vi.fn(),
  }));
  let settle: ((result: boolean) => void) | undefined;
  sent.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  act(() => undo.result.current.discardFiles(files));
  const { requestId } = request('undo_all_file_changes');
  act(() => window.onUndoAllFileResult?.(JSON.stringify({ requestId: 'other', success: true })));
  expect(undo.result.current.isDiscardingAll).toBe(true);
  act(() => window.onUndoAllFileResult?.(JSON.stringify({ requestId, success: false, results: [
    { filePath: 'a', status: 'success', success: true }, { filePath: 'b', status: 'conflict', success: false },
  ] })));
  await act(async () => { settle?.(true); });
  expect(onUndoFiles).toHaveBeenCalledWith([files[0]], { provider: 'codex', sessionId: 'thread' });
  sent.mockResolvedValueOnce(false);
  await act(async () => { undo.result.current.undoFile(files[1]); });
  expect(undo.result.current.undoingFiles.size).toBe(0);
  expect(onUndoFiles).toHaveBeenCalledTimes(1);
  expect(sent).toHaveBeenCalledTimes(2);
});

it('closes the workspace diff when the page switches bindings', () => {
  const diff = renderHook(() => useCodexWorkspaceDiff());
  act(() => { window.dispatchEvent(new CustomEvent('codex-workspace-diff', { detail: { repository: true } })); });
  expect(diff.result.current.open).toBe(true);
  rebind();
  expect(diff.result.current.open).toBe(false);
  expect(diff.result.current.result).toBeNull();
});
