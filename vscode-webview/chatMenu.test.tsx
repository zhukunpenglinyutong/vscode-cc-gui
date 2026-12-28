import { Providers, sent } from './testPage';
import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import App from '../webview/src/App';
import { STORAGE_KEYS } from '../webview/src/types/provider';
import { isRecord, readPageState } from './pageState';

async function openMenu(provider: string) {
  window.__INITIAL_TAB_PROVIDER__ = provider;
  const view = render(<App />, { wrapper: Providers });
  await waitFor(() => expect(view.container.querySelector('.button-area-left .selector-button')).toBeTruthy());
  const trigger = view.container.querySelector('.button-area-left .selector-button');
  if (!trigger) throw new Error('Missing configuration button');
  fireEvent.click(trigger);
  const menu = view.getByTestId('config-option-runtime-provider').parentElement;
  if (!menu) throw new Error('Missing menu');
  return { view, trigger, menu, options: within(menu) };
}

it.each(['codex', 'claude'])('opens all quick settings for %s in the chat footer', async provider => {
  const { menu, trigger, options } = await openMenu(provider);
  expect(trigger.querySelector('.codicon-settings')).toBeTruthy();
  expect(menu.firstElementChild).toBe(options.getByTestId('config-option-agent'));
  expect(options.getByTestId('config-option-node-processes')).toBeTruthy();
  expect(options.getAllByRole('switch')).toHaveLength(2);
  expect(menu.lastElementChild).toBe(options.getByTestId('config-option-official-docs'));
});

function payload(calls: string[][], event: string) {
  const line = calls.filter(([line]) => line.startsWith(event + ':')).at(-1)?.[0];
  if (!line) throw Error('Missing ' + event);
  const data: unknown = JSON.parse(line.slice(event.length + 1));
  if (!isRecord(data)) throw Error('Malformed ' + event);
  return data;
}

function reply(data: object) {
  act(() => { window.dispatchEvent(new MessageEvent('message', { data })); });
}

it('keeps a restored Codex model on a late partial catalog without changing the next chat default', async () => {
  const legacy = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = legacy;
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const view = render(<App />, { wrapper: Providers });
  const trigger = await view.findByTestId('model-config-trigger');
  act(() => window.applyBackendTabState?.(JSON.stringify({ provider: 'codex', model: 'custom-existing' })));
  expect(trigger.textContent).toContain('custom-existing');
  const { requestId } = payload(legacy.mock.calls, 'codex_native_list_models');
  await act(async () => {
    window.dispatchEvent(new CustomEvent('codex-native-data', { detail: {
      requestType: 'codex_native_list_models', requestId, data: [{ id: 'other-model' }],
    } }));
  });
  expect(trigger.textContent).toContain('custom-existing');
  expect(sent.mock.calls.filter(([line]) => line.startsWith('set_model:'))).toEqual([]);
  fireEvent.click(trigger);
  fireEvent.click(view.getByText('other-model'));
  await waitFor(() => expect(sent).toHaveBeenCalledWith('set_model:other-model'));
  expect(trigger.textContent).toContain('other-model');
});

it('opens Add Model from the Codex picker with the same validation and conflict checks as settings', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const view = render(<App />, { wrapper: Providers });
  const trigger = await view.findByTestId('model-config-trigger');
  fireEvent.click(trigger);
  const add = view.getByTestId('model-config-dropdown').querySelector('.selector-option-add');
  if (!add) throw Error('Missing Add Model shortcut');
  fireEvent.click(add);
  const dialog = within(view.getByRole('dialog'));
  const input = dialog.getByPlaceholderText(/Model ID/);
  fireEvent.change(input, { target: { value: '-invalid' } });
  fireEvent.click(dialog.getByText('Add'));
  expect(dialog.getByRole('alert')).toBeTruthy();
  expect(localStorage.getItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS)).toBeNull();
  fireEvent.change(input, { target: { value: 'custom-codex' } });
  const external = JSON.stringify([{ id: 'changed-in-settings' }]);
  localStorage.setItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS, external);
  fireEvent.click(dialog.getByText('Add'));
  expect(dialog.getByRole('alert').textContent).toContain('Models changed');
  expect(localStorage.getItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS)).toBe(external);
  localStorage.removeItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS);
  fireEvent.click(dialog.getByText('Add'));
  expect(localStorage.getItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS)).toContain('custom-codex');
  expect(localStorage.getItem(STORAGE_KEYS.CLAUDE_CUSTOM_MODELS)).toBeNull();
  fireEvent.click(dialog.getByText('Close'));
  fireEvent.click(trigger);
  expect(view.getByText('custom-codex')).toBeTruthy();
});

it('uses the prompt library only in the current binding and opens VS Code documentation', async () => {
  const legacy = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = legacy;
  const { view, trigger, options } = await openMenu('codex');
  const prompts = options.getByTestId('config-option-agent');
  fireEvent.keyDown(prompts, { key: 'Enter' });
  const request = payload(legacy.mock.calls, 'ecosystem_settings');
  expect(request).toMatchObject({ action: 'list', tab: 'agents', scope: 'global' });
  const list = { type: 'ecosystem_settings_result', success: true, version: 'a',
    rows: [{ id: 'sample', name: 'Review', body: 'Inspect the diff.' }] };
  reply({ ...list, requestId: 'wrong' });
  expect(view.queryByText('Review')).toBeNull();
  reply({ ...list, requestId: request.requestId });
  fireEvent.click(within(prompts).getByText('Review'));
  expect(view.container.querySelector('[data-tooltip="Review"]')).toBeTruthy();
  expect(legacy.mock.calls.some(([line]) => line.startsWith('set_selected_agent:'))).toBe(false);
  window.__ccguiBinding = 2;
  fireEvent(window, new Event('ccgui-binding'));
  expect(view.container.querySelector('[data-tooltip="Review"]')).toBeNull();
  fireEvent.click(trigger);
  fireEvent.click(view.getByTestId('config-option-official-docs'));
  expect(sent).toHaveBeenCalledWith(expect.stringMatching(/^open_browser:https:\/\/github.com\/zhukunpenglinyutong\/vscode-cc-gui/));
  expect(view.queryByTestId('config-option-agent')).toBeNull();
});

it('toggles Codex summary visibility without changing effort or Claude settings', async () => {
  const legacy = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = legacy;
  const { view, options } = await openMenu('codex');
  const content = [{ type: 'thinking', native: true, thinking: 'Reasoning summary' }, { type: 'text', text: 'Answer' }];
  act(() => window.updateMessages?.(JSON.stringify([
    { type: 'user', content: 'question' },
    { type: 'assistant', content: 'Answer', raw: { type: 'assistant', message: { content } } },
  ]), 1));
  await waitFor(() => expect(view.container.querySelector('.thinking-block')).toBeTruthy());
  const toggle = options.getAllByRole('switch')[1];
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  expect(readPageState().showThinking).toBe(false);
  expect(view.container.querySelector('.thinking-block')).toBeNull();
  expect(view.container.textContent).toContain('Answer');
  fireEvent.click(toggle);
  expect(view.container.querySelector('.thinking-block')).toBeTruthy();
  expect(legacy.mock.calls.some(([line]) => /^(set_thinking_enabled|set_session_supplier|update_provider):/.test(line))).toBe(false);
  expect(sent.mock.calls.some(([line]) => line.startsWith('set_reasoning_effort:'))).toBe(false);
});

it('keeps Claude thinking at its acknowledged value until the matching session replies', async () => {
  const legacy = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = legacy;
  const { options } = await openMenu('claude');
  const toggle = options.getAllByRole('switch')[1];
  const respond = (request: object, enabled: boolean) => act(() => {
    window.onSessionSuppliers?.(JSON.stringify({ ...request, sessionId: null, bindingToken: 'token',
      suppliers: [{ id: 'demo', name: 'Demo', available: true }], supplierId: 'demo', thinkingEnabled: enabled }));
  });
  const read = await waitFor(() => payload(legacy.mock.calls, 'get_session_suppliers'));
  respond(read, true);
  fireEvent.click(toggle);
  const save = payload(legacy.mock.calls, 'set_session_supplier');
  expect(save).toMatchObject({ supplierId: 'demo', thinkingEnabled: false, bindingToken: 'token' });
  respond(read, false);
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  respond(save, false);
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});

it('confirms the observed process, rechecks after failure and rejects a late snapshot', async () => {
  const { view, options } = await openMenu('codex');
  const proc = { id: 'observed', provider: 'codex', pid: 321, activeRequestCount: 0, startedAt: Date.now() };
  const read = payload(sent.mock.calls, 'chat_process');
  reply({ type: 'chat_process_snapshot', requestId: read.requestId, process: proc });
  const item = options.getByTestId('config-option-node-processes');
  fireEvent.click(item);
  const restart = item.querySelector('.codicon-debug-restart');
  if (!restart) throw Error('Missing restart button');
  fireEvent.click(restart);
  fireEvent.mouseLeave(item);
  const dialog = view.getByRole('dialog');
  expect(payload(sent.mock.calls, 'chat_process')).toEqual(read);
  sent.mockResolvedValueOnce(false);
  await act(async () => { fireEvent.click(within(dialog).getAllByRole('button')[1]); });
  const actions = sent.mock.calls.filter(([line]) => line.startsWith('chat_process:'));
  expect(actions).toHaveLength(3);
  expect(payload([actions[1]], 'chat_process')).toEqual({ action: 'restart', pid: 321, id: 'observed' });
  reply({ type: 'chat_process_snapshot', requestId: read.requestId, process: null });
  expect(item.textContent).toContain('PID 321');
  reply({ type: 'chat_process_snapshot', requestId: payload(actions, 'chat_process').requestId, process: null });
  expect(item.textContent?.includes('PID 321')).toBe(false);
});
