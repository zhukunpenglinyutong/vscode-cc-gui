import { act, fireEvent, render } from '@testing-library/react';
import { Providers, sent } from './testPage';
import i18n from '../webview/src/i18n/config';
import App from '../webview/src/App';
import { CliUpdateNotice } from '../webview/src/components/CliUpdate';
import { CliUpdateProvider } from '../webview/src/components/CliUpdate/CliUpdateProvider';
import { isRecord } from './pageState';

const parse = (line: string) => {
  const request: unknown = JSON.parse(line.slice(line.indexOf(':') + 1));
  if (!isRecord(request) || typeof request.requestId !== 'string') throw new Error('missing request');
  return request;
};
const currentVersion = '0.163.0';
const latestVersion = '0.177.4';

it('offers manual update checks for the current CLI without opening provider settings', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  fireEvent.click(await view.findByRole('button', { name: i18n.t('common.settings') }));
  fireEvent.click(await view.findByRole('button', { name: i18n.t('settings.dependencies') }));
  const button = await view.findByRole('button', { name: i18n.t('settings.cli.update.check') });
  const headings = view.getByRole('main').querySelectorAll('h3');
  expect(headings[0].textContent).toBe(i18n.t('settings.dependency.title'));
  expect(headings[1].textContent).toBe('Codex CLI');
  const commands = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = commands;
  await act(async () => fireEvent.click(button));
  expect(commands).toHaveBeenCalledWith(expect.stringMatching(/^check_cli_update:/));
  const check = parse(commands.mock.calls[0][0]);
  expect(check).toMatchObject({ id: 'codex', manual: true });
  await act(async () => window.onCliUpdateCheck?.(JSON.stringify({ ...check,
    result: { currentVersion, latestVersion, updateAvailable: true, homebrew: false },
  })));
  expect(view.getByRole('main').textContent).toContain(latestVersion);
  expect(window.onCliUpdateCheck).toBeUndefined();
  expect(sent.mock.calls.some(([line]) => line.startsWith('install_cli_update:'))).toBe(false);
});

it('keeps the manual check bound to Kimi beside the Codex management link', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'kimi';
  const view = render(<App />, { wrapper: Providers });
  fireEvent.click(await view.findByRole('button', { name: i18n.t('common.settings') }));
  fireEvent.click(await view.findByRole('button', { name: i18n.t('settings.dependencies') }));
  const check = await view.findByRole('button', { name: i18n.t('settings.cli.update.check') });
  expect(view.getByRole('heading', { name: 'Kimi CLI' })).toBeTruthy();
  const auto = view.getByRole('checkbox', { name: i18n.t('settings.cli.update.auto') });
  const checked = auto.matches(':checked');
  const calls = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = calls;
  fireEvent.click(check);
  expect(calls).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^check_cli_update:/));
  const request = parse(calls.mock.calls[0][0]);
  expect(request).toMatchObject({ id: 'kimi', manual: true });
  act(() => window.onCliUpdateCheck?.(JSON.stringify({ ...request, result: null })));
  expect(view.getByText(i18n.t('settings.cli.update.failed'))).toBeTruthy();
  expect(auto.matches(':checked')).toBe(checked);
  expect(calls).toHaveBeenCalledTimes(1);
});

it('sends a bound update request and retires progress and queued jobs with their binding', async () => {
  vi.useFakeTimers();
  try {
    const commands = vi.fn<(line: string) => boolean>().mockReturnValue(true);
    window.sendToJava = commands;
    const view = render(<CliUpdateProvider provider="codex" sessionId="codex" chat busy={false}>
      <CliUpdateNotice onOpenSettings={() => { throw new Error('settings disabled'); }} />
    </CliUpdateProvider>);
    act(() => vi.advanceTimersByTime(1500));
    const check = parse(commands.mock.calls[0][0]);
    expect(check).toMatchObject({ id: 'codex', manual: false });
    const result = { currentVersion, latestVersion, updateAvailable: true, homebrew: true };
    act(() => window.onCliUpdateCheck?.(JSON.stringify({ ...check, result })));
    const install = view.container.querySelectorAll('button')[1];
    await act(async () => fireEvent.click(install));
    expect(sent).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/^install_cli_update:/));
    const request = parse(sent.mock.calls[0][0]);
    expect(request).toMatchObject({ id: 'codex', currentVersion, latestVersion });
    const receive = window.onCliUpdateInstall;
    act(() => receive?.(JSON.stringify({ ...request, status: 'updated', version: currentVersion })));
    expect(view.queryByRole('progressbar')).toBeTruthy();
    act(() => { window.dispatchEvent(new Event('ccgui-binding')); });
    expect(window.onCliUpdateInstall).toBeUndefined();
    act(() => receive?.(JSON.stringify({ ...request, status: 'updated', version: latestVersion })));
    expect(view.queryByRole('complementary')).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});
