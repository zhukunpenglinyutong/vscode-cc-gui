import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';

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
