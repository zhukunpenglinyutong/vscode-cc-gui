import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';

it('opens a fresh Codex tab with the matching welcome logo and accepts the saved controls', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const outgoing = window.sendToJava = vi.fn<(line: string) => void>();
  const { container } = render(<App />, { wrapper: Providers });
  await act(async () => {});
  expect(container.querySelector('.messages-container [aria-expanded] svg title')?.textContent).toBe('OpenAI');
  expect(container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('codex');
  const selection = { permissionMode: 'bypassPermissions', approvalPreset: 'full-access',
    sandboxSource: 'user', sandboxSelection: 'danger-full-access', collaborationMode: 'default' };
  act(() => {
    window.dispatchEvent(new CustomEvent('codex-interaction-response', {
      detail: JSON.stringify({ requestType: 'codex_mode_snapshot', selection }),
    }));
    window.applyBackendTabState?.(JSON.stringify({ provider: 'codex', permissionMode: selection.permissionMode,
      model: 'gpt-6.3-astra', reasoningEffort: 'xhigh' }));
  });
  expect(container.querySelector('.mode-full-auto-active')).toBeTruthy();
  expect(container.querySelector('.button-area')?.textContent).toMatch(/gpt-6\.3-astra\s+xhigh/i);
  const newTab = container.querySelector('.header-right .codicon-split-horizontal');
  if (!newTab) throw new Error('Missing new tab button');
  fireEvent.click(newTab);
  expect(outgoing.mock.calls.filter(([line]) => line.startsWith('create_new_'))).toEqual([['create_new_tab:']]);
});

it('offers only Claude and Codex, and restores native controls on the acknowledged provider', async () => {
  const view = render(<App />, {wrapper: Providers});
  await act(async () => {});
  const button = () => view.container.querySelector<HTMLButtonElement>('button.provider-compact');
  const open = () => {
    const trigger = button();
    if (!trigger) throw new Error('No provider picker');
    fireEvent.click(trigger);
  };
  open();
  const options = Array.from(document.querySelectorAll('[role="menuitemradio"]'));
  expect(options).toHaveLength(2);
  fireEvent.click(options[1]);
  expect(window.sendToJava).toHaveBeenCalledWith(expect.stringMatching(/^create_new_session:.*"provider":"codex"/));
  act(() => window.applyBackendTabState?.(JSON.stringify({provider:'codex',permissionMode:'default'})));
  await waitFor(() => expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('codex'));
  const modelPicker = view.getByTestId('model-config-trigger');
  fireEvent.click(modelPicker);
  expect(view.getByTestId('model-config-option-speed')).toBeTruthy();
  expect(view.getByTestId('model-config-option-effort')).toBeTruthy();
  expect(view.queryByTestId('model-config-option-context')).toBeNull();
  fireEvent.click(modelPicker);
  for (const [i, command] of ['codex_preconnect', 'codex_release_thread'].entries()) {
    open();
    const actions = document.querySelectorAll('.provider-cli-footer-btn');
    expect(actions).toHaveLength(2);
    await act(async () => fireEvent.click(actions[i]));
    expect(sent).toHaveBeenCalledWith(command + ':{}');
  }
});
