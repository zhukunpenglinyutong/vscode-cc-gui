import { act, fireEvent, render } from '@testing-library/react';
import '../webview/src/i18n/config';
import './testPage';
import ProviderSettings from './ProviderSettings';
import { isRecord } from './pageState';

function setup() {
  const commands = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = commands;
  const view = render(<ProviderSettings currentProvider="claude" />);
  function ready() {
    const read = last();
    if (read.event !== 'provider_settings') throw Error('expected a provider list read');
    act(() => { window.dispatchEvent(new MessageEvent('message', {
      data: { ...read, type: 'provider_settings_result', status: 'success', rows: [], revision: 'first' },
    })); });
  }
  ready();
  function codex() {
    fireEvent.click(view.getByRole('tab', { name: 'Codex' }));
    ready();
  }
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
  function backupCalls() {
    return commands.mock.calls.map(([line]) => line).filter(line => !line.startsWith('provider_settings:'));
  }
  return { last, view, backupCalls, reply, codex };
}

it('G2 previews only names and statuses and submits selected indices with a page capability', () => {
  const { view, last, reply, backupCalls, codex } = setup();
  codex();
  fireEvent.click(view.getByRole('button', { name: 'Import' }));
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
  expect(view.getByText(/MCP, skills, notifications and hooks/)).toBeTruthy();
  const [one, two, three] = view.getAllByRole('checkbox');
  expect(three.hasAttribute('disabled')).toBe(true);
  fireEvent.click(one);
  fireEvent.click(two);
  fireEvent.click(view.getByText(/\(2\)/));
  expect(last()).toMatchObject({ event: 'save_imported_codex_providers', indices: [0, 1], selection: 'selection-id' });
  expect(backupCalls()[1].includes('fixture.db')).toBe(false);
  expect(backupCalls()[1].includes('one')).toBe(false);
  const save = last();
  reply(result);
  expect(view.queryByText('fixture.db')).toBeNull();
  reply({ ...save, skipped: 1, imported: 2 });
  expect(last()).toMatchObject({ event: 'provider_settings', action: 'read', engine: 'codex' });
  expect(view.getByText(/Added 2/).getAttribute('role')).toBe('status');
  reply({ ...save, status: 'failed' });
  expect(view.queryByRole('alert')).toBeNull();
});

it('G2 releases native dialogs on unmount, timeout and engine changes without replay', () => {
  vi.useFakeTimers();
  try {
    const { view, backupCalls, last, reply, codex } = setup();
    fireEvent.click(view.getByRole('button', { name: 'Export' }));
    const request = last();
    act(() => vi.advanceTimersByTime(180001));
    expect(view.getByRole('alert').textContent).toContain('Timed out');
    expect(last()).toMatchObject({ action: 'cancel' });
    reply({ ...request, exported: 1, skipped: 0, skippedProviders: [] });
    expect(view.queryByRole('status')).toBeNull();
    fireEvent.click(view.getByRole('button', { name: 'Export' }));
    codex();
    expect(backupCalls().at(-1)).toContain('provider_backup:');
    expect(backupCalls().at(-1)).toContain('"engine":"claude"');
    expect(backupCalls().at(-1)).toContain('"action":"cancel"');
    fireEvent.click(view.getByRole('button', { name: 'Export' }));
    view.unmount();
    expect(backupCalls().at(-1)).toContain('provider_backup:');
    expect(backupCalls().at(-1)).toContain('"engine":"codex"');
    expect(backupCalls().at(-1)).toContain('"action":"cancel"');
    expect(backupCalls()).toHaveLength(6);
  } finally { vi.useRealTimers(); }
});

it('keeps cc-switch on Codex and cancels a preview without leaking the selection to the next file', () => {
  const { view, last, reply } = setup();
  const menu = view.getByRole('button', { name: 'Import' });
  fireEvent.click(menu);
  expect(view.queryByText(/cc-switch/)).toBeNull();
  fireEvent.keyDown(menu, { key: 'Escape' });
  expect(view.queryByText('Import from CC GUI backup')).toBeNull();
  const open = () => {
    fireEvent.click(menu);
    fireEvent.click(view.getByText('Import from CC GUI backup'));
    const read = last();
    expect(read).toMatchObject({ event: 'provider_backup', engine: 'claude', action: 'select' });
    reply({ ...read, fileName: 'fixture', selection: 'file-id', rows: [{ name: 'one', status: 'new' }] });
  };
  open();
  expect(view.queryByText(/MCP, skills, notifications and hooks/)).toBeNull();
  fireEvent.click(view.getByRole('checkbox'));
  expect(view.getByText('Add').hasAttribute('disabled')).toBe(true);
  fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
  expect(last()).toMatchObject({ action: 'cancel', engine: 'claude' });
  open();
  expect(view.getByRole('checkbox')).toHaveProperty('checked', false);
});
