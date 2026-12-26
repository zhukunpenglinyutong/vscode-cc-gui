import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import '../webview/src/i18n/config';
import { sent } from './testPage';
import { useCodexSubscriptionQuota } from '../webview/src/hooks/useCodexPlanUsage';
import { useCodexNativeCatalog } from '../webview/src/hooks/useCodexNativeCatalog';
import { useCliModels } from '../webview/src/hooks/providers/useCliModels';
import { ContextToolsRight } from '../webview/src/components/ChatInputBox/ContextToolsRight';
import { ProviderSelect } from '../webview/src/components/ChatInputBox/selectors/ProviderSelect';
import { useChatInputCompletionsCoordinator } from '../webview/src/components/ChatInputBox/hooks/useChatInputCompletionsCoordinator';
import { CodexSkillsProvider } from '../webview/src/contexts/CodexSkillsContext';
import { selectedCodexSkillInputs } from '../webview/src/components/ChatInputBox/providers/dollarCommandProvider';
import { setupSlashCommandsCallback } from '../webview/src/components/ChatInputBox/providers/slashCommandProvider';
import { codexModelReasoningEfforts } from '../webview/src/utils/codexReasoningCapabilities';
import { installRuntimeProviderDispatchers } from '../webview/src/utils/runtimeProviderCapabilities';

const outgoing = vi.fn<(message: string) => boolean>();
beforeEach(() => {
  window.sendToJava = outgoing.mockReset().mockReturnValue(true);
  installRuntimeProviderDispatchers();
});
const payload = (name: string) => {
  const wire = outgoing.mock.calls.filter(([message]) => message.startsWith(name + ':')).at(-1)?.[0];
  if (!wire) throw new Error('No request for ' + name);
  return wire.slice(name.length + 1);
};
const receive = (requestType: string, data: unknown[], extra = {}) => {
  const { requestId } = JSON.parse(payload(requestType));
  act(() => { window.dispatchEvent(new CustomEvent('codex-native-data', {
    detail: { requestType, requestId, data, ...extra },
  })); });
};

it('drops in-flight and displayed quota when account, supplier or binding changes', async () => {
  const quota = renderHook(() => useCodexSubscriptionQuota());
  const id = () => payload('get_codex_subscription_quota');
  const snapshot = JSON.stringify({ status: 'ok', windows: { fiveHour: { usedPercent: 5 }, weekly: {} } });
  const first = id();
  act(() => window.updateCodexSubscriptionQuota?.(snapshot, first));
  expect(quota.result.current?.status).toBe('ok');
  await act(async () => window.updateActiveCodexProvider?.('{}'));
  expect(quota.result.current).toBeUndefined();
  const second = id();
  expect(second === first).toBe(false);
  await act(async () => { window.dispatchEvent(new Event('ccgui-binding')); });
  const third = id();
  expect(third === second).toBe(false);
  act(() => window.updateCodexSubscriptionQuota?.(snapshot, second));
  expect(quota.result.current).toBeUndefined();
  act(() => window.updateCodexSubscriptionQuota?.(snapshot, third));
  expect(quota.result.current?.status).toBe('ok');
  await act(async () => { window.dispatchEvent(new CustomEvent('codex-runtime-event',
    { detail: { payload: { method: 'account/updated' } } })); });
  expect(quota.result.current).toBeUndefined();
});

it('session model source refetches and removes obsolete Ultra on account changes', async () => {
  renderHook(() => useCliModels('codex', 'session'));
  const event = 'codex_native_list_models';
  receive(event, [{ model: 'new', supportedReasoningEfforts: [{ reasoningEffort: 'ultra' }] }]);
  expect(codexModelReasoningEfforts('new')).toEqual(['ultra']);
  const first = payload(event);
  await act(async () => window.updateActiveCodexProvider?.('{}'));
  expect(codexModelReasoningEfforts('new')).toBeUndefined();
  expect(payload(event) === first).toBe(false);
});

it('refetches when a different binding opened while the model picker was unmounted', () => {
  const picker = () => renderHook(() => useCliModels('codex', 'session'));
  const old = picker();
  const event = 'codex_native_list_models';
  receive(event, [{ model: 'earlier', supportedReasoningEfforts: ['ultra'] }]);
  const first = payload(event);
  old.unmount();
  window.__ccguiBinding = 2;
  picker();
  expect(payload(event) === first).toBe(false);
  expect(codexModelReasoningEfforts('earlier')).toBeUndefined();
});

it('does not show a different conversation’s quota when hovering Codex in a Claude panel', () => {
  const view = render(<ProviderSelect value="claude" />);
  fireEvent.click(view.getByRole('button'));
  const codex = view.container.querySelector('[data-provider-id="codex"]');
  if (!codex) throw new Error('No Codex option');
  fireEvent.focus(codex);
  fireEvent.keyDown(codex, { key: 'ArrowRight' });
  expect(outgoing.mock.calls.some(([line]) => line.startsWith('get_codex_subscription_quota:'))).toBe(false);
  expect(codex.querySelector('.codicon-chevron-right')).toBeNull();
});

it('shows native MCP status and waits for the matching write receipt before reloading', async () => {
  const view = render(<ContextToolsRight currentProvider="codex" hasMessages={false} statusPanelExpanded={false} />);
  const button = view.container.querySelector('[data-codex-mcp]');
  if (!button) throw new Error('No Codex MCP entry');
  fireEvent.click(button);
  receive('codex_native_mcp_status', [{ name: 'demo', runtimeStatus: 'connected', tools: ['echo'] }]);
  receive('get_codex_mcp_servers', [{ name: 'demo', enabled: true }], { version: 'v1' });
  expect(view.getByText('demo')).toBeTruthy();
  const toggle = view.getByRole('checkbox');
  let approve: () => void = () => { throw new Error('No pending write'); };
  sent.mockReturnValueOnce(new Promise(resolve => { approve = () => resolve(true); }));
  fireEvent.click(toggle);
  expect(sent.mock.calls[0][0]).toContain('toggle_codex_mcp_server:');
  expect(outgoing.mock.calls.some(([line]) => line.startsWith('codex_native_mcp_reload:'))).toBe(false);
  await act(async () => approve());
  await waitFor(() => expect(payload('codex_native_mcp_reload')).toContain('requestId'));
  receive('codex_native_mcp_reload', [], { error: 'failed' });
  expect(view.getByRole('alert')).toBeTruthy();
});

it('keeps the selected native skill path through $ completion beside an unreadable skill', async () => {
  const editor = document.createElement('div');
  document.body.appendChild(editor);
  editor.innerText = '$fi';
  const caret = document.createRange();
  caret.selectNodeContents(editor);
  caret.collapse(false);
  window.getSelection()?.removeAllRanges();
  window.getSelection()?.addRange(caret);
  setupSlashCommandsCallback();
  window.updateSlashCommands?.(JSON.stringify([{ name: '/compact' }]));
  const { result } = renderHook(() => useChatInputCompletionsCoordinator({
    editableRef: { current: editor }, sharedComposingRef: { current: false }, justRenderedTagRef: { current: false },
    getTextContent: () => editor.innerText, pathMappingRef: { current: new Map() }, setCursorAfterPath: vi.fn(),
    closeAllCompletionsRef: { current: vi.fn() }, handleInputRef: { current: vi.fn() }, currentProvider: 'codex',
  }), { wrapper: ({ children }) =>
    <CodexSkillsProvider provider="codex" sessionId="stable">{children}</CodexSkillsProvider> });
  const skill = { name: 'fixture-review', path: '/P/.agents/skills/fixture-review/SKILL.md' };
  receive('codex_native_list_skills', [{ skills: [skill], errors: [{ message: 'damaged' }] }]);
  act(() => result.current.debouncedDetectCompletion());
  await waitFor(() => expect(result.current.dollarCommandCompletion.items[0]?.label).toBe('$fixture-review'));
  act(() => result.current.dollarCommandCompletion.selectActive());
  expect(editor.innerText.trim()).toBe('$fixture-review');
  expect(selectedCodexSkillInputs(editor.innerText)).toEqual([skill]);
  expect(selectedCodexSkillInputs('plain message')).toEqual([]);
  const event = 'codex_native_list_skills';
  const id = payload(event);
  await act(async () => { window.dispatchEvent(new Event('ccgui-binding')); });
  expect(payload(event) === id).toBe(false);
  expect(selectedCodexSkillInputs(editor.innerText)).toEqual([]);
  const replacement = payload(event);
  await act(async () => {
    window.dispatchEvent(new CustomEvent('codex-runtime-event', { detail: { kind: 'runtimeReset' } }));
  });
  expect(payload(event)).toBe(replacement);
  await act(async () => {
    window.dispatchEvent(new CustomEvent('codex-runtime-event', { detail: { kind: 'runtimeReconnected' } }));
  });
  expect(payload(event) === replacement).toBe(false);
  editor.remove();
});

it('withdraws Ultra on release and waits for a new connection before refreshing', async () => {
  renderHook(() => useCliModels('codex', 'session'));
  const event = 'codex_native_list_models';
  receive(event, [{ model: 'earlier', supportedReasoningEfforts: ['ultra'] }]);
  const first = payload(event);
  const emit = (kind: string) => act(async () => {
    window.dispatchEvent(new CustomEvent('codex-runtime-event', { detail: { kind, payload: {} } }));
  });
  await emit('runtimeReset');
  expect(codexModelReasoningEfforts('earlier')).toBeUndefined();
  expect(payload(event)).toBe(first);
  await emit('runtimeReconnected');
  expect(payload(event) === first).toBe(false);
});

const supplierSnapshot = (supplierId: string, busy = false) => new CustomEvent('session-supplier-snapshot', {
  detail: { provider: 'codex', supplierId, bindingToken: supplierId, busy },
});

it('refreshes skills on reconnect even when the reset happened before mount', async () => {
  renderHook(() => useCodexNativeCatalog('codex', '', true, 'skills'));
  const event = 'codex_native_list_skills';
  const first = payload(event);
  await act(async () => {
    window.dispatchEvent(new CustomEvent('codex-runtime-event', { detail: { kind: 'runtimeReconnected' } }));
  });
  expect(payload(event) === first).toBe(false);
});

it('does not carry a deferred supplier switch into a replacement chat binding', async () => {
  renderHook(() => useCodexNativeCatalog('codex', '', true, 'skills'));
  const event = 'codex_native_list_skills';
  const first = payload(event);
  await act(async () => {
    window.dispatchEvent(supplierSnapshot('one'));
    window.dispatchEvent(supplierSnapshot('two', true));
  });
  expect(payload(event)).toBe(first);
  await act(async () => { window.dispatchEvent(new Event('ccgui-binding')); });
  const replacement = payload(event);
  expect(replacement === first).toBe(false);
  await act(async () => { window.dispatchEvent(supplierSnapshot('three')); });
  expect(payload(event)).toBe(replacement);
});

it('does not restart unrelated MCP reads on skill recovery or supplier snapshots', async () => {
  renderHook(() => useCodexNativeCatalog('codex', '', true, 'mcp'));
  const event = 'codex_native_mcp_status';
  const first = payload(event);
  await act(async () => {
    window.dispatchEvent(supplierSnapshot('one'));
    window.dispatchEvent(supplierSnapshot('two'));
  });
  expect(payload(event)).toBe(first);
  await act(async () => {
    window.dispatchEvent(new CustomEvent('codex-runtime-event', { detail: { kind: 'runtimeReset' } }));
    window.dispatchEvent(new CustomEvent('codex-runtime-event', {
      detail: { kind: 'runtimeStateChanged', payload: { state: 'ready' } },
    }));
  });
  expect(payload(event)).toBe(first);
});

it('keeps a conflicting MCP draft without submitting it against a fresh snapshot', async () => {
  const view = render(<ContextToolsRight currentProvider="codex" hasMessages={false} statusPanelExpanded={false} />);
  const button = view.container.querySelector('[data-codex-mcp]');
  if (!button) throw new Error('No Codex MCP entry');
  fireEvent.click(button);
  const rows = [{ name: 'demo', enabled: true, editable: true }];
  receive('codex_native_mcp_status', []);
  receive('get_codex_mcp_servers', rows, { version: 'v1' });
  fireEvent.click(view.getByRole('button', { name: /edit/i }));
  const spec = view.getByRole('textbox', { name: /JSON/i });
  const draft = '{"command":"unchanged"}';
  fireEvent.change(spec, { target: { value: draft } });
  const save = view.getByRole('button', { name: /save/i });
  sent.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.click(save); });
  expect(sent.mock.calls[0][0]).toContain('"version":"v1"');
  receive('get_codex_mcp_servers', rows, { version: 'v2' });
  expect(spec).toHaveProperty('value', draft);
  expect(save).toHaveProperty('disabled', true);
  await act(async () => { fireEvent.click(save); });
  expect(sent).toHaveBeenCalledTimes(1);
});
