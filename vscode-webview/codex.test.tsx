import { act, fireEvent, render, waitFor, within } from '@testing-library/react';
import { Providers, sent } from './testPage';
import App from '../webview/src/App';
import i18n from '../webview/src/i18n/config';

it('shows the workspace fix only for the current provider switch and keeps Claude selected', async () => {
  const previousLanguage = i18n.language;
  await i18n.changeLanguage('zh');
  try {
    const view = render(<App />, { wrapper: Providers });
    await act(async () => {});
    const picker = view.container.querySelector('button.provider-compact');
    if (!picker) throw new Error('Missing provider picker');
    for (const [reason, hint] of [
      ['workspace_missing', '打开文件夹'],
      ['workspace_untrusted', '工作区信任'],
      ['working_directory_unavailable', '工作目录'],
    ]) {
      fireEvent.click(picker);
      fireEvent.click(view.getAllByRole('menuitemradio')[1]);
      const token = window.__sessionTransitionToken;
      if (!token) throw new Error('Missing transition token');
      act(() => window.sessionTransitionFailed?.('fallback', 'stale', reason));
      expect(view.container.textContent.includes(hint)).toBe(false);
      act(() => window.sessionTransitionFailed?.('fallback', token, reason));
      expect(view.container.textContent).toContain(hint);
      expect(view.container.textContent.includes('fallback')).toBe(false);
      expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('claude');
    }
  } finally {
    await act(async () => { await i18n.changeLanguage(previousLanguage); });
  }
});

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
});

async function openCliSettings(provider: string) {
  window.__INITIAL_TAB_PROVIDER__ = provider;
  const outgoing = window.sendToJava = vi.fn<(line: string) => void>();
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  const picker = view.container.querySelector('button.provider-compact');
  if (!picker) throw new Error('Missing provider picker');
  fireEvent.click(picker, { detail: 1 });
  const footer = view.container.querySelectorAll('.provider-dropdown .provider-cli-footer-btn');
  expect(footer).toHaveLength(1);
  expect(footer[0].textContent).toBe(i18n.t('providers.manageCli'));
  expect(footer[0].querySelector('.codicon-settings')).toBeTruthy();
  fireEvent.click(footer[0]);
  expect(view.queryByRole('menu')).toBeNull();
  expect(await view.findByRole('tab', { name: i18n.t('settings.providerTab.cli'), selected: true })).toBeTruthy();
  expect(outgoing).toHaveBeenCalledWith('get_cli_status:catalog');
  expect(outgoing.mock.calls.some(([line]) => line.startsWith('create_new_session:'))).toBe(false);
  expect(sent.mock.calls.some(([line]) => /^codex_(preconnect|release_thread):/.test(line))).toBe(false);
  return view;
}

it.each(['claude', 'codex'])('opens CLI management from the single %s picker footer without changing sessions', async provider => {
  const view = await openCliSettings(provider);
  act(() => window.updateCliStatus?.('{"error":"unavailable"}'));
  expect(view.getByText(i18n.t('settings.cli.loadFailed'))).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: i18n.t('settings.cli.retry') }));
  act(() => window.updateCliStatus?.(JSON.stringify({ codex: { id: 'codex', installed: true } })));
  const installed = within(view.getByTestId('cli-installed-group'));
  fireEvent.click(installed.getByText(i18n.t('settings.cli.tools.codex.name')));
  const connect = installed.queryByRole('button', { name: i18n.t('chat.codex_preconnect') });
  const release = installed.queryByRole('button', { name: i18n.t('chat.codex_release_thread') });
  if (provider === 'codex') {
    if (!connect || !release) throw new Error('Missing Codex thread controls');
    await act(async () => fireEvent.click(connect));
    expect(sent).toHaveBeenCalledWith('codex_preconnect:{}');
    expect(view.getByText(i18n.t('chat.codex_preconnect_done'))).toBeTruthy();
    sent.mockResolvedValueOnce(false);
    await act(async () => fireEvent.click(release));
    expect(sent).toHaveBeenCalledWith('codex_release_thread:{}');
    expect(view.getByText(i18n.t('chat.codexThreadFailed'))).toBeTruthy();
    expect(view.queryByText(i18n.t('chat.codex_release_thread_done'))).toBeNull();
  } else {
    expect(connect).toBeNull();
    expect(release).toBeNull();
  }
  fireEvent.click(view.getByRole('button', { name: i18n.t('common.back') }));
  expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe(provider);
});

it('ignores late thread acknowledgements after switching sessions', async () => {
  const view = await openCliSettings('codex');
  act(() => window.updateCliStatus?.(JSON.stringify({ codex: { id: 'codex', installed: true } })));
  const installed = within(view.getByTestId('cli-installed-group'));
  fireEvent.click(installed.getByText(i18n.t('settings.cli.tools.codex.name')));
  const connect = installed.getByRole('button', { name: i18n.t('chat.codex_preconnect') });
  const release = installed.getByRole('button', { name: i18n.t('chat.codex_release_thread') });
  let finish: ((ok: boolean) => void) | undefined;
  sent.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  fireEvent.click(release);
  expect(connect.hasAttribute('disabled')).toBe(true);
  expect(release.hasAttribute('disabled')).toBe(true);
  act(() => {
    window.__ccguiBinding = 2;
    window.dispatchEvent(new Event('ccgui-binding'));
  });
  await act(async () => finish?.(true));
  expect(view.queryByText(i18n.t('chat.codex_release_thread_done'))).toBeNull();
  expect(view.queryByRole('tablist')).toBeNull();
  expect(view.container.querySelector('button.provider-compact')).toBeTruthy();
});
