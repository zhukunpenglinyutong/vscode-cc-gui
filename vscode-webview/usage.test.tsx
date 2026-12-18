import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { useUsage } from '../webview/src/components/UsageStatistics/useUsage';
import { aggregate, csv, money, type Row } from '../webview/src/components/UsageStatistics/data';
import { copyPoster } from '../webview/src/components/UsageStatistics/share/ShareSheet';
import App from '../webview/src/App';
import i18n from '../webview/src/i18n/config';
import { Providers } from './testPage';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import SettingsCenter from './SettingsCenter';

const worker = vi.hoisted(() => ({ postMessage: vi.fn(), terminate: vi.fn(), onmessage: vi.fn() }));
vi.mock('../webview/src/components/UsageStatistics/report.worker?worker&inline', () => ({
  default: class { constructor() { return worker; } },
}));
const commands = vi.fn<(line: string) => boolean>();
beforeEach(() => {
  commands.mockReset().mockReturnValue(true);
  worker.postMessage.mockClear();
  window.sendToJava = commands;
});
afterEach(() => { vi.restoreAllMocks(); });
function ids(type: string) {
  return commands.mock.calls.filter(([value]) => value.startsWith(type + ':')).map(([value]) => {
    const id = value.match(/"id":"([a-zA-Z0-9-]+)"/)?.[1];
    if (!id) throw new Error('Missing ID');
    return id;
  });
}

it('opens usage on demand through preferences, closes service on binding change', async () => {
  const view = render(<App />, { wrapper: Providers });
  expect(ids('usage_sync')).toHaveLength(0);
  fireEvent.click(await view.findByRole('button', { name: i18n.t('common.settings') }));
  fireEvent.click(await view.findByRole('button', { name: i18n.t('settings.usage') }));
  await waitFor(() => expect(ids('usage_sync')).toHaveLength(1));
  expect(document.querySelector('#usage-actions button')).toBeTruthy();
  act(() => { window.dispatchEvent(new Event('ccgui-binding')); });
  expect(ids('usage_stop')).toEqual(ids('usage_sync'));
  expect(window.onUsageStatistics).toBeUndefined();
});

it('hides, resumes and retries only one source, rejects stale jobs and stale worker results', () => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const { result, unmount } = renderHook(useUsage);
  const [first] = ids('usage_sync');
  hidden.mockReturnValue(true);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  expect(ids('usage_stop')).toEqual([first]);
  hidden.mockReturnValue(false);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  const second = ids('usage_sync')[1];
  expect(second === first).toBe(false);
  act(() => window.onUsageStatistics?.(first, { phase: 'failed' }));
  expect(result.current.status.phase).toBe('find');
  const rows: Row[] = [
    ['Claude',result.current.filter.today+'T12','model','private',130,25,0,0,0.023,1],
    ['Gemini',result.current.filter.today+'T12','','',3,0,0,0,null,1],
  ];
  act(() => {
    window.onUsageStatistics?.(second, { phase: 'batch', batch: rows });
    window.onUsageStatistics?.(second, { phase: 'done', updated: Date.now() });
  });
  const snapshot = worker.postMessage.mock.calls.at(-1)?.[0];
  const report = aggregate(rows, snapshot.filter);
  expect(money(report.info)).toBe('≥ $0.02');
  expect(/private|model/.test(csv(report))).toBe(false);
  act(() => result.current.setFilter(old => ({ ...old, source: 'Claude', period: 0 })));
  const latest = worker.postMessage.mock.calls.at(-1)?.[0];
  expect(ids('usage_sync')).toHaveLength(2);
  act(() => {
    worker.onmessage({ data: { sequence: latest.sequence, report: aggregate(rows, latest.filter) } });
    worker.onmessage({ data: { sequence: snapshot.sequence, report } });
  });
  expect(result.current.report?.info.n).toBe(155);
  act(() => result.current.sync('DSH'));
  expect(commands.mock.calls.at(-1)?.[0]).toContain('"source":"DSH"');
  act(() => result.current.pause());
  unmount();
  expect(ids('usage_stop')).toEqual([first,ids('usage_sync')[2]]);
  expect(worker.terminate).toHaveBeenCalled();
});

it('reports clipboard rejection without uploading or saving', async () => {
  const write = vi.spyOn(navigator.clipboard, 'write').mockRejectedValue(new Error());
  expect(await copyPoster('data:image/png;base64,AQ==')).toBe(false);
  expect(commands).toHaveBeenCalledTimes(0);
  write.mockResolvedValue(undefined);
  expect(await copyPoster('data:image/png;base64,AQ==')).toBe(true);
});

it('exposes eleven settings destinations at 320px, restores the previous section after usage and returns to chat', async () => {
  const width = window.innerWidth;
  try {
    window.innerWidth = 320;
    const view = render(<App />, { wrapper: Providers });
    const button = (key:string) => view.findByRole('button',{name:i18n.t(key)});
    fireEvent.click(await button('common.settings'));
    const basic = await button('settings.basic.title');
    expect(basic.getAttribute('aria-current')).toBe('page');
    expect(document.querySelectorAll('.ccgui-center nav [role=button][aria-label]')).toHaveLength(11);
    for (const key of ['settings.prompts','settings.promptEnhancer.title','settings.commit.title']) {
      expect(view.queryByRole('button', {name:i18n.t(key)})).toBeNull();
    }
    expect(await button('settings.dependencies')).toBeTruthy();
    const toggle = document.querySelector('.ccgui-center nav [aria-expanded=false][title]');
    if(!toggle) throw Error('Expected collapsed sidebar');
    fireEvent.keyDown(toggle,{key:'Enter'});
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(await button('settings.other.title'),{key:' '});
    fireEvent.click(await button('settings.usage'));
    await waitFor(()=>expect(ids('usage_sync')).toHaveLength(1));
    fireEvent.click(await button('common.back'));
    expect((await button('settings.other.title')).getAttribute('aria-current')).toBe('page');
    expect(ids('usage_stop')).toEqual(ids('usage_sync'));
    fireEvent.click(await button('common.back'));
    expect(await button('common.settings')).toBeTruthy();
  } finally { window.innerWidth = width; }
});

it('falls back to basic settings for a hidden initial tab without requesting its data', async () => {
  function Entry() {
    const { settingsInitialTab, setSettingsInitialTab } = useUIState();
    if (!settingsInitialTab) return <button onClick={() => setSettingsInitialTab('prompts')}>Open prompts</button>;
    return <SettingsCenter currentProvider="claude" />;
  }
  const view = render(<Entry />, {wrapper:Providers});
  fireEvent.click(await view.findByRole('button', {name:'Open prompts'}));
  expect(view.getByRole('button', {name:i18n.t('settings.basic.title')}).getAttribute('aria-current')).toBe('page');
  expect(commands.mock.calls.some(([line]) => line.startsWith('ecosystem_settings:'))).toBe(false);
});
