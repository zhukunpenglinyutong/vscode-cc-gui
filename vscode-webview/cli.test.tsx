import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';

afterEach(() => { delete window.__ccguiCliModes; });

it('uses the host CLI list and restores Grok without reissuing a provider transition', async () => {
  window.__ccguiCliModes = { grok:['default','acceptEdits'], zcode:['default'] };
  const view = render(<App />, {wrapper: Providers});
  await act(async () => {});
  const button = view.container.querySelector('button.provider-compact');
  if (!button) throw new Error('missing provider menu');
  fireEvent.click(button);
  const rows = Array.from(document.querySelectorAll('[role="menuitemradio"]'));
  expect(rows.map(row => row.getAttribute('data-provider-id'))).toEqual(['claude','codex','grok','zcode']);
  fireEvent.click(button);
  act(() => window.applyBackendTabState?.(JSON.stringify({provider:'grok',model:'grok-4.6',permissionMode:'default'})));
  await waitFor(() => expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('grok'));
  expect(window.sendToJava).toHaveBeenCalledWith('get_cli_models:grok');
  expect(sent.mock.calls.some(([event]) => event.startsWith('create_new_session'))).toBe(false);
  act(() => window.applyBackendTabState?.(JSON.stringify({provider:'kimi',model:'bad'})));
  expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('grok');
});
