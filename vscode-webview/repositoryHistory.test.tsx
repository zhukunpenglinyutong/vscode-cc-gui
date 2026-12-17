import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { sent } from './testPage';
import HistoryView from '../webview/src/components/history/HistoryView';

const actions = {
  onLoadSession: vi.fn(), onDeleteSession: vi.fn(), onDeleteSessions: vi.fn(), onExportSession: vi.fn(),
  onToggleFavorite: vi.fn(), onUpdateTitle: vi.fn(), onRegenerateTitle: vi.fn(), onConvertToCliSession: vi.fn(),
  regeneratingTitleSessionIds: new Set<string>(),
};
function mount(provider: string) {
  const session = { provider, sessionId: 'foreign', title: 'Sibling', cwd: '/linked', requiresCwdConfirmation: true };
  render(<HistoryView {...actions} currentProvider={provider} historyData={{ success: true, sessions: [session] }} />);
  fireEvent.click(screen.getByText('Sibling'));
  return within(screen.getByRole('dialog'));
}

function request(n: number) {
  const line = sent.mock.calls[n][0];
  expect(line.startsWith('read_repository_history:')).toBe(true);
  return JSON.parse(line.slice(line.indexOf(':') + 1));
}

function reply(data: object) {
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'repository_history_page', ...data } })); });
}

it('shows the grouped list directly below the filters without requesting startup preferences', () => {
  const session = { provider: 'codex', sessionId: 'local', title: 'Local session' };
  const { container } = render(<HistoryView {...actions} currentProvider="codex"
    historyData={{ success: true, source: 'native', sessions: [session] }} />);
  expect(container.querySelector('.history-header + .history-list .history-group')).toBeTruthy();
  expect(screen.getByText(session.title)).toBeTruthy();
  expect(window.sendToJava).toHaveBeenCalledTimes(0);
});

it.each(['claude', 'codex'])('previews %s sibling text without loading the session or invoking links', async provider => {
  const modal = mount(provider);
  expect(screen.getByText(/history.repositoryLabel/)).toBeTruthy();
  expect(modal.getByText('/linked')).toBeTruthy();
  const first = request(0);
  expect(first).toMatchObject({ provider, sessionId: 'foreign', cwd: '/linked' });
  const rows = [{ type: 'assistant', content: '<a href="file:///Q">history</a>' }];
  await act(async () => { reply({ ...first, rows, cwd: '/Q', cursor: null }); });
  expect(screen.queryByText(/history<\/a>/)).toBeNull();
  reply({ ...first, rows, cursor: 'next' });
  expect(modal.getByText(rows[0].content)).toBeTruthy();
  expect(modal.queryByRole('link')).toBeNull();
  fireEvent.click(modal.getByText('history.loadMore'));
  const second = request(1);
  expect(second.cursor).toBe('next');
  reply({ ...second, cursor: null, rows: [{ type: 'user', content: 'earlier' }] });
  expect(modal.getByText('earlier')).toBeTruthy();
  expect(modal.getByText(rows[0].content)).toBeTruthy();
  fireEvent.keyDown(window, { key: 'Escape' });
  reply({ ...first, rows, cursor: 'next' });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(actions.onLoadSession).toHaveBeenCalledTimes(0);
});

it('does not turn a rejected preview into a session load and ignores late data after rebind', async () => {
  sent.mockResolvedValueOnce(false);
  const modal = mount('claude');
  await act(async () => {});
  expect(modal.getByRole('alert')).toBeTruthy();
  act(() => { window.dispatchEvent(new Event('ccgui-binding')); });
  reply({ ...request(0), rows: [{ type: 'user', content: 'abandoned' }], cursor: null });
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(actions.onLoadSession).toHaveBeenCalledTimes(0);
});
