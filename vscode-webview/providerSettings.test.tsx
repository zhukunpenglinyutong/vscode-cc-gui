import { act, fireEvent, render } from '@testing-library/react';
import '../webview/src/i18n/config';
import './testPage';
import ProviderSettings from './ProviderSettings';
import { isRecord } from './pageState';

function setup() {
  const calls = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = calls;
  const view = render(<ProviderSettings currentProvider="claude" initialSubTab="codex" />);
  function last() {
    const raw = calls.mock.calls.at(-1)?.[0];
    if (!raw?.startsWith('provider_settings:')) throw new Error('missing request');
    const data: unknown = JSON.parse(raw.slice(raw.indexOf(':') + 1));
    if (!isRecord(data)) throw new Error('bad request');
    return data;
  }
  function reply(fields: Record<string, unknown>) {
    act(() => { window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'provider_settings_result', status: 'success', revision: 'first', rows: [], ...fields },
    })); });
  }
  return { view, last, reply };
}

it('G8 keeps the draft until the matching host receipt and never requests a credential in the webview', () => {
  const { view, last, reply } = setup();
  const read = last();
  expect(read).toMatchObject({ action: 'read', engine: 'codex' });
  reply({ ...read, revision: 'first' });
  fireEvent.click(view.getByText('Add provider'));
  fireEvent.change(view.getByLabelText('Provider name'), { target: { value: 'Local test' } });
  expect(view.container.querySelector('input[type="password"]')).toBeNull();
  fireEvent.submit(view.getByRole('form'));
  const add = last();
  expect(add).toMatchObject({ action: 'add', revision: 'first', details: { name: 'Local test', auth: 'key' } });
  reply({ ...add, engine: 'claude' });
  reply({ ...read, requestId: 'late' });
  expect(view.getByDisplayValue('Local test')).toBeTruthy();
  reply({ ...add, status: 'cancelled' });
  expect(view.getByDisplayValue('Local test')).toBeTruthy();
  fireEvent.submit(view.getByRole('form'));
  reply({ ...last(), revision: 'second', rows: [{ name: 'Local test', id: 'local', active: false }] });
  expect(view.queryByRole('form')).toBeNull();
  expect(view.getByText('Local test')).toBeTruthy();
});

it('G8 cancels outstanding approvals on unmount and ignores cross-page or malformed receipts', () => {
  const { view, last, reply } = setup();
  const request = last();
  reply({ ...request, rows: [{ name: 'Unsafe' }] });
  expect(view.queryByText('Unsafe')).toBeNull();
  fireEvent.click(view.getByText('Refresh'));
  const next = last();
  view.unmount();
  expect(last()).toMatchObject({ action: 'cancel', target: next.requestId });
});

it('G8 re-reads after timeout instead of repeating a deletion and rejects late success', () => {
  vi.useFakeTimers();
  try {
    const { view, last, reply } = setup();
    const rows = [{ name: 'Existing', id: 'existing', active: false }];
    reply({ ...last(), rows });
    fireEvent.click(view.getByTitle('Delete'));
    const deletion = last();
    expect(deletion).toMatchObject({ action: 'delete', id: 'existing' });
    act(() => vi.advanceTimersByTime(95_000));
    expect(last()).toMatchObject({ action: 'read' });
    reply({ ...deletion, rows: [] });
    expect(view.getByText('Existing')).toBeTruthy();
    reply({ ...last(), rows });
    expect(view.getByText('Existing')).toBeTruthy();
  } finally {
    vi.useRealTimers();
  }
});
