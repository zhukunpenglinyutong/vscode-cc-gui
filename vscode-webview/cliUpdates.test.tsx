import { act, fireEvent, render } from '@testing-library/react';
import { Providers, sent } from './testPage';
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
  const trigger = view.container.querySelector('button.chat-preferences-button');
  if (!trigger) throw new Error('missing chat preferences');
  await act(async () => fireEvent.click(trigger));
  const commands = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = commands;
  const button = view.getByRole('dialog').querySelector('.codicon-cloud-download')?.parentElement;
  if (!button) throw new Error('missing update control');
  await act(async () => fireEvent.click(button));
  expect(commands).toHaveBeenCalledWith(expect.stringMatching(/^check_cli_update:/));
  const check = parse(commands.mock.calls[0][0]);
  expect(check).toMatchObject({ id: 'codex', manual: true });
  await act(async () => window.onCliUpdateCheck?.(JSON.stringify({ ...check,
    result: { currentVersion, latestVersion, updateAvailable: true, homebrew: false },
  })));
  expect(view.getByRole('dialog').textContent).toContain(latestVersion);
  expect(window.onCliUpdateCheck).toBeUndefined();
  expect(sent.mock.calls.some(([line]) => line.startsWith('install_cli_update:'))).toBe(false);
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
