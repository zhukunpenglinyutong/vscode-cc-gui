import { act, fireEvent, render } from '@testing-library/react';
import '../webview/src/i18n/config';
import './testPage';
import BackupSection from '../webview/src/components/settings/BackupSection';
import { isRecord } from './pageState';

function setup() {
  const commands = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = commands;
  const view = render(<BackupSection />);
  function last() {
    const payload = commands.mock.calls.at(-1)?.[0];
    if (!payload) throw new Error('command expected');
    const data: unknown = JSON.parse(payload.slice(payload.indexOf(':') + 1));
    if (!isRecord(data)) throw new Error('object expected');
    return { event: payload.split(':')[0], ...data };
  }
  function reply(fields: Record<string, unknown>) {
    act(() => { window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'provider_backup_result', status: 'success', ...fields },
    })); });
  }
  return { last, view, commands, reply };
}

it('G2 previews only names and statuses and submits selected indices with a page capability', () => {
  const { view, last, reply, commands } = setup();
  fireEvent.click(view.getByText('Codex'));
  fireEvent.click(view.getByText(/cc-switch.db/));
  const select = last();
  expect(select.event).toEqual('open_file_chooser_for_codex_cc_switch');
  const result = { ...select, fileName: 'fixture.db', selection: 'selection-id',
    rows: [{ name: 'one', status: 'new' }, { name: 'two', status: 'conflict' }, { name: 'three', status: 'duplicate' }] };
  reply({ ...result, requestId: 'other' });
  reply({ ...result, engine: 'claude' });
  expect(view.queryByText('fixture.db')).toBeNull();
  reply(result);
  expect(view.getByText('fixture.db')).toBeTruthy();
  const [one, two, three] = view.getAllByRole('checkbox');
  expect(three.hasAttribute('disabled')).toBe(true);
  fireEvent.click(one);
  fireEvent.click(two);
  fireEvent.click(view.getByText(/\(2\)/));
  expect(last()).toMatchObject({ event: 'save_imported_codex_providers', indices: [0, 1], selection: 'selection-id' });
  expect(commands.mock.calls[1][0].includes('fixture.db')).toBe(false);
  expect(commands.mock.calls[1][0].includes('one')).toBe(false);
  const save = last();
  reply(result);
  expect(view.queryByText('fixture.db')).toBeNull();
  reply({ ...save, skipped: 1, imported: 2 });
  expect(view.getByRole('status').textContent).toContain('Added 2');
  reply({ ...save, status: 'failed' });
  expect(view.queryByRole('alert')).toBeNull();
});

it('G2 releases native dialogs on unmount, timeout and engine changes without replay', () => {
  vi.useFakeTimers();
  try {
    const { view, commands, last, reply } = setup();
    fireEvent.click(view.getByText(/Export claude/));
    const request = last();
    act(() => vi.advanceTimersByTime(180001));
    expect(view.getByRole('alert').textContent).toContain('Timed out');
    expect(last()).toMatchObject({ action: 'cancel' });
    reply({ ...request, exported: 1, skipped: 0, skippedProviders: [] });
    expect(view.queryByRole('status')).toBeNull();
    fireEvent.click(view.getByText(/Export claude/));
    fireEvent.click(view.getByText('Codex'));
    expect(last()).toMatchObject({ action: 'cancel', engine: 'claude' });
    fireEvent.click(view.getByText(/Export codex/));
    view.unmount();
    expect(last()).toMatchObject({ action: 'cancel', engine: 'codex' });
    expect(commands).toHaveBeenCalledTimes(6);
  } finally { vi.useRealTimers(); }
});
