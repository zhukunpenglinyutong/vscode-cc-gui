import { act, fireEvent, render, within } from '@testing-library/react';
import { Providers, sent } from './testPage';
import { isRecord } from './pageState';
import CliSection from '../webview/src/components/settings/CliSection';
import { CliUpdateProvider } from '../webview/src/components/CliUpdate/CliUpdateProvider';
import i18n from '../webview/src/i18n/config';

const old = { installed: true, error: 'old', version: '0.142.3', minimumVersion: '0.146.0', path: '/old/codex' };
const report = (status: object) => act(() => window.updateCliStatus?.(JSON.stringify({
  codex: { id: 'codex', ...status },
})));

function request(calls: [string][], event: string) {
  const line = calls.find(([value]) => value.startsWith(event + ':'))?.[0];
  if (!line) throw new Error('Missing request for ' + event);
  const payload: unknown = JSON.parse(line.slice(event.length + 1));
  if (!isRecord(payload) || payload.id !== 'codex' || typeof payload.requestId !== 'string') {
    throw new Error('Unbound request for ' + event);
  }
  return { id: payload.id, requestId: payload.requestId };
}

it('shows the detected Codex version, upgrade requirement and path without enabling thread actions', async () => {
  const previous = i18n.language;
  try {
    const view = render(<CliSection activeProvider="codex" />, { wrapper: Providers });
    await act(async () => { await i18n.changeLanguage('zh'); });
    report(old);
    const installed = within(view.getByTestId('cli-installed-group'));
    expect(installed.getByText('v0.142.3')).toBeTruthy();
    expect(installed.getByText(/升级.*0\.146\.0/)).toBeTruthy();
    expect(view.getByText(i18n.t('settings.cli.summary', { installed: 1, total: 10 }))).toBeTruthy();
    fireEvent.click(installed.getByText('Codex CLI'));
    expect(installed.getByText(old.path, { selector: 'code' })).toBeTruthy();
    expect(installed.getByText(i18n.t('settings.cli.update.check'))).toBeTruthy();
    expect(installed.queryByText(i18n.t('chat.codex_preconnect'))).toBeNull();
    expect(installed.queryByText(i18n.t('chat.codex_release_thread'))).toBeNull();
  } finally {
    await act(async () => { await i18n.changeLanguage(previous); });
  }
});

it('keeps a failed launcher out of the missing group and removes its diagnostic after a new probe', async () => {
  const view = render(<CliSection activeProvider="codex" />, { wrapper: Providers });
  await act(async () => {});
  report({ installed: false, error: 'failed', path: '/broken/codex' });
  const failed = within(view.getByTestId('cli-failed-group'));
  expect(failed.getByText(/Node\.js.*CODEX_BIN/)).toBeTruthy();
  fireEvent.click(failed.getByText('Codex CLI'));
  expect(failed.getByText('/broken/codex', { selector: 'code' })).toBeTruthy();
  expect(view.queryByTestId('cli-installed-group')).toBeNull();
  expect(within(view.getByTestId('cli-missing-group')).queryByText('Codex CLI')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: i18n.t('settings.cli.refresh') }));
  report({ installed: false, error: 'missing' });
  expect(view.queryByTestId('cli-failed-group')).toBeNull();
  expect(within(view.getByTestId('cli-missing-group')).getByText('Codex CLI')).toBeTruthy();
  expect(view.container.textContent.includes('/broken/codex')).toBe(false);
});

it('rejects an invalid Codex minimum version without presenting an installed CLI', async () => {
  const view = render(<CliSection activeProvider="codex" />, { wrapper: Providers });
  await act(async () => {});
  report({ ...old, minimumVersion: {} });
  expect(view.getByText(i18n.t('settings.cli.loadFailed'))).toBeTruthy();
  expect(view.queryByTestId('cli-installed-group')).toBeNull();
});

it.each(['timeout', 'malformed'])('retires old warnings and ignores late results after a %s refresh', async reason => {
  const view = render(<CliSection activeProvider="codex" />, { wrapper: Providers });
  await act(async () => {});
  report(old);
  vi.useFakeTimers();
  try {
    fireEvent.click(view.getByRole('button', { name: i18n.t('settings.cli.refresh') }));
    if (reason === 'timeout') act(() => vi.advanceTimersByTime(15_000));
    else act(() => window.updateCliStatus?.('invalid'));
    expect(view.getByText(i18n.t('settings.cli.loadFailed'))).toBeTruthy();
    expect(view.queryByTestId('cli-installed-group')).toBeNull();
    expect(view.queryByText(i18n.t('settings.cli.summary', { installed: 1, total: 10 }))).toBeNull();
    report(old);
    expect(view.queryByTestId('cli-installed-group')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: i18n.t('settings.cli.retry') }));
    report({ installed: true, version: '0.179.0' });
    expect(view.getByText('v0.179.0')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});

it.each([true, false])('refreshes the actual launcher after a matching upgrade (overlapping read: %s)', async overlap => {
  const commands = window.sendToJava = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  const view = render(<CliUpdateProvider provider="codex" sessionId={null} chat={false} busy={false}>
    <CliSection activeProvider="codex" />
  </CliUpdateProvider>, { wrapper: Providers });
  await act(async () => {});
  report(old);
  fireEvent.click(view.getByText('Codex CLI'));
  fireEvent.click(view.getByText(i18n.t('settings.cli.update.check')));
  const check = request(commands.mock.calls, 'check_cli_update');
  const offer = { currentVersion: old.version, latestVersion: '0.179.0', updateAvailable: true, homebrew: true };
  act(() => window.onCliUpdateCheck?.(JSON.stringify({ ...check, result: offer })));
  fireEvent.click(view.getByText(i18n.t('settings.cli.update.now')));
  const reply = request(sent.mock.calls, 'install_cli_update');
  const notify = (version: string) => act(() => window.onCliUpdateInstall?.(JSON.stringify({ ...reply, status: 'updated', version })));
  const reads = () => commands.mock.calls.filter(([line]) => line === 'get_cli_status:catalog').length;
  notify(old.version);
  expect(reads()).toBe(1);
  if (overlap) fireEvent.click(view.getByRole('button', { name: i18n.t('settings.cli.refresh') }));
  notify(offer.latestVersion);
  expect(reads()).toBe(2);
  if (overlap) {
    report(old);
    expect(reads()).toBe(3);
  }
  report({ installed: true, path: '/new/codex', version: offer.latestVersion });
  const installed = within(view.getByTestId('cli-installed-group'));
  expect(installed.getByText('v0.179.0')).toBeTruthy();
  expect(installed.getByText('/new/codex', { selector: 'code' })).toBeTruthy();
  expect(installed.queryByText(/0\.146\.0/)).toBeNull();
  expect(installed.getByText(i18n.t('chat.codex_preconnect'))).toBeTruthy();
});
