import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import '../webview/src/i18n/config';
import { Providers, sent } from './testPage';
import AdvancedSettings from './AdvancedSettings';
import { ModeSelect } from '../webview/src/components/ChatInputBox/selectors/ModeSelect';
import { CODEX_MODELS } from '../webview/src/components/ChatInputBox/types';
import { useAppChatController } from '../webview/src/useAppChatController';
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

it('opens a new Codex tab with full access selected and waits for the actual sandbox', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const { result } = renderHook(() => useModelProviderState({ addToast: vi.fn(), t: useTranslation().t }));
  expect(result.current).toMatchObject({
    permissionMode: 'acceptEdits', codexPermissionMode: 'acceptEdits', codexApprovalPreset: 'request',
    codexSandboxSelection: 'danger-full-access', codexSandboxSource: 'default', codexEffectiveSandbox: null,
  });
  const view = render(<AdvancedSettings tab="permissions" currentProvider="codex"
    codexPermissionMode={result.current.codexPermissionMode} codexSandboxSelection={result.current.codexSandboxSelection}
    codexSandboxSource={result.current.codexSandboxSource} codexSandboxEffective={result.current.codexEffectiveSandbox} />);
  expect(view.getByRole('radio', { checked: true }).getAttribute('value')).toBe('danger-full-access');
  expect(view.getByText(/Codex defaults to danger-full-access/)).toBeTruthy();
  expect(view.getByText(/Desired: danger-full-access/).textContent).toContain('Waiting for native confirmation');
  expect(sent.mock.calls.some(([line]) => line.startsWith('codex_update_settings:'))).toBe(false);
  await act(async () => { result.current.handleModeSelect('acceptEdits'); });
  expect(request('codex_update_settings').settings.sandboxSelection).toBe('danger-full-access');
  await act(async () => { result.current.handleModeSelect('auto'); });
  expect(request('codex_update_settings').settings).toMatchObject({
    approvalPreset: 'auto', sandboxSelection: 'workspace-write',
  });
});

it('keeps the host sandbox on a rejected change and accepts the narrowed approval preset', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const addToast = vi.fn();
  const { result } = renderHook(() => useModelProviderState({ addToast, t: useTranslation().t }));
  const migrated = { permissionMode: 'acceptEdits', collaborationMode: 'default', approvalPreset: 'request',
    sandboxSelection: 'workspace-write', sandboxSource: 'migrated' };
  receive({ requestType: 'codex_mode_snapshot', selection: migrated });
  expect(result.current).toMatchObject({ codexSandboxSelection: 'workspace-write', codexSandboxSource: 'migrated' });
  expect(sent.mock.calls.some(([line]) => line.startsWith('codex_update_settings:'))).toBe(false);
  const selection = { ...migrated, approvalPreset: 'sandboxed-auto', sandboxSource: 'user' };
  receive({ requestType: 'codex_update_settings', selection });
  sent.mockResolvedValueOnce(false);
  await act(async () => result.current.handleCodexSandboxSelectionChange('danger-full-access'));
  expect(addToast).toHaveBeenCalledWith(expect.any(String), 'error');
  expect(result.current).toMatchObject({ codexSandboxSelection: 'workspace-write', codexApprovalPreset: 'sandboxed-auto' });
});

it('applies the host selection and clears old model and effort when the next workspace has none', async () => {
  const addToast = vi.fn();
  const view = renderHook(() => {
    const model = useModelProviderState({ addToast, t: useTranslation().t });
    useAppChatController({ model, applyHistoryModel: vi.fn(), setPermissionDialogTimeoutSeconds: vi.fn() });
    return model;
  }, { wrapper: Providers });
  await act(async () => {});
  const restore = (model: string, reasoningEffort: string, permissionMode: string) => act(() => {
    window.applyBackendTabState?.(JSON.stringify({ provider: 'codex', model, reasoningEffort, permissionMode }));
  });
  receive({ requestType: 'codex_mode_snapshot', selection: { permissionMode: 'bypassPermissions',
    approvalPreset: 'full-access', sandboxSource: 'user', sandboxSelection: 'danger-full-access', collaborationMode: 'default' } });
  restore('gpt-6.3-astra', 'xhigh', 'bypassPermissions');
  expect(view.result.current).toMatchObject({ selectedModel: 'gpt-6.3-astra', reasoningEffort: 'xhigh',
    permissionMode: 'bypassPermissions', codexSandboxSelection: 'danger-full-access' });
  rebind();
  restore('', '', 'acceptEdits');
  expect(view.result.current).toMatchObject({ selectedModel: CODEX_MODELS[0].id, reasoningEffort: 'high',
    permissionMode: 'acceptEdits', codexSandboxSelection: 'danger-full-access', codexSandboxSource: 'default' });
  expect(sent.mock.calls.some(([line]) => /^(set_model|set_reasoning_effort|codex_update_settings):/.test(line))).toBe(false);
});

it('does not echo placeholder selections on Codex entry and waits for model and effort receipts', async () => {
  const addToast = vi.fn();
  const send = window.sendToJava = vi.fn<(line: string) => void>();
  const model = renderHook(() => useModelProviderState({ addToast, t: useTranslation().t }));
  act(() => model.result.current.handleProviderSelect('codex'));
  expect(send.mock.calls.some(([line]) => /^set_(model|mode):/.test(line))).toBe(false);
  const before = model.result.current.selectedModel;
  sent.mockResolvedValueOnce(false);
  await act(async () => model.result.current.handleModelSelect('gpt-6.3-astra'));
  expect(sent).toHaveBeenCalledWith('set_model:gpt-6.3-astra');
  expect(model.result.current.selectedModel).toBe(before);
  expect(addToast).toHaveBeenCalledWith(expect.any(String), 'error');
  await act(async () => model.result.current.handleModelSelect('gpt-6.3-astra'));
  expect(model.result.current.selectedModel).toBe('gpt-6.3-astra');
  let settle: ((result: boolean) => void) | undefined;
  sent.mockImplementationOnce(() => new Promise(resolve => { settle = resolve; }));
  act(() => model.result.current.handleReasoningChange('medium'));
  expect(model.result.current.reasoningEffort).toBe('high');
  await act(async () => model.result.current.handleReasoningChange('xhigh'));
  expect(sent).toHaveBeenCalledWith('set_reasoning_effort:xhigh');
  await act(async () => { settle?.(true); });
  expect(model.result.current.reasoningEffort).toBe('xhigh');
});

it('keeps the five Codex modes separate from the /approvals controls', () => {
  const change = vi.fn();
  const view = render(<ModeSelect provider="codex" value="bypassPermissions" onChange={change} />);
  const trigger = view.getByRole('button');
  fireEvent.click(trigger);
  const options = () => Array.from(view.container.querySelectorAll('.selector-option'));
  expect(options().map(row => row.getAttribute('data-testid'))).toEqual([
    'mode-option-default', 'mode-option-plan', 'mode-option-acceptEdits', 'mode-option-auto', 'mode-option-bypassPermissions',
  ]);
  expect(view.container.querySelector('.selected .check-mark')?.closest('.selector-option')).toBe(options()[4]);
  expect(view.queryByRole('combobox')).toBeNull();
  expect(view.queryByRole('status')).toBeNull();
  fireEvent.click(options()[1]);
  expect(change).toHaveBeenCalledWith('plan');
  expect(view.container.querySelector('.selector-dropdown')).toBeNull();
  act(() => { window.dispatchEvent(new Event('ccgui-approvals')); });
  expect(options()).toHaveLength(0);
  expect(view.getAllByRole('combobox')).toHaveLength(3);
  fireEvent.click(trigger);
  fireEvent.click(trigger);
  expect(options()).toHaveLength(5);
  expect(view.queryByRole('combobox')).toBeNull();
});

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
  expect(values()).toEqual(['default', 'request', 'danger-full-access']);
  receive({ requestType: 'codex_mode_snapshot', selection: { permissionMode: 'plan', collaborationMode: 'plan',
    approvalPreset: 'sandboxed-auto', sandboxSelection: 'read-only', sandboxSource: 'user' },
    effective: { collaborationMode: 'plan', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'workspace-write' } });
  expect(values()).toEqual(['plan', 'sandboxed-auto', 'read-only']);
  expect(view.getByRole('status').textContent).toContain('workspace-write');
  rebind();
  expect(values()).toEqual(['default', 'request', 'danger-full-access']);
});

it('keeps a rejected mode out of the next prompt and forgets in-flight state on binding change', async () => {
  const addToast = vi.fn();
  const model = renderHook(() => useModelProviderState({ addToast, t: useTranslation().t }));
  act(() => model.result.current.setCurrentProvider('codex'));
  sent.mockResolvedValueOnce(false);
  await act(async () => { model.result.current.handleModeSelect('bypassPermissions'); });
  expect(request('codex_update_settings').settings.sandboxSelection).toBe('danger-full-access');
  expect(model.result.current.permissionMode).toBe('acceptEdits');
  expect(model.result.current.codexApprovalPreset).toBe('request');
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
  expect(model.result.current.permissionMode).toBe('acceptEdits');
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
