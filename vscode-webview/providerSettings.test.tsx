import { act, fireEvent, render, within } from '@testing-library/react';
import '../webview/src/i18n/config';
import './testPage';
import { STORAGE_KEYS, SPECIAL_PROVIDER_IDS } from '../webview/src/types/provider';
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
  fireEvent.click(view.getByRole('button', { name: 'Add' }));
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
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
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

it('uses the Codex local card and brand fallback, hides endpoints and preserves remarks', () => {
  const { view, last, reply } = setup();
  const details = { auth: 'key', endpoint: 'https://example.test/v1', model: '', name: 'Example', remark: '' };
  reply({ ...last(), rows: [
    { id: SPECIAL_PROVIDER_IDS.CODEX_CLI_LOGIN, name: 'native', active: true, native: true },
    { id: 'one', name: 'Example', active: false, details },
    { id: 'two', name: 'With note', active: false, details: { ...details, remark: 'My note', model: 'mimo-v2.5-pro' } },
  ] });
  expect(view.getByText('Codex CLI Login')).toBeTruthy();
  expect(view.container.querySelector('.codicon-key')).toBeTruthy();
  expect(view.container.querySelector('[data-drag-sort-id="one"] svg title')?.textContent).toMatch(/OpenAI/i);
  expect(view.container.querySelector('[data-drag-sort-id="two"] [aria-label="XiaomiMiMo"]')).toBeTruthy();
  expect(view.queryByText(details.endpoint)).toBeNull();
  expect(view.getByText('My note')).toBeTruthy();
  expect(view.queryByText(/Changes affect global/)).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Global settings' }));
  expect(view.getByText(/Changes affect global/)).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: /Revoke/ }));
  expect(last()).toMatchObject({ action: 'revoke', id: SPECIAL_PROVIDER_IDS.CODEX_CLI_LOGIN });
  reply({ ...last(), status: 'cancelled' });
  expect(view.getByRole('button', { name: /Revoke/ })).toBeTruthy();
});

it('explains how to replace a Codex key and waits for Save before requesting the native prompt', () => {
  const { view, last, reply } = setup();
  const details = { name: 'Existing', endpoint: 'https://example.test', model: '', auth: 'key', remark: '' };
  const read = last();
  reply({ ...read, rows: [{ name: details.name, id: 'one', active: true, details }] });
  fireEvent.click(view.getByTitle('Edit'));
  const checkbox = view.getByRole('checkbox', {
    name: 'Replace API key', description: /Save.*confirm.*VS Code.*password/i, checked: false,
  });
  fireEvent.click(checkbox);
  expect(last()).toEqual(read);
  expect(view.container.querySelector('input[type="password"]')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Save' }));
  expect(last()).toMatchObject({ action: 'update', id: 'one', engine: 'codex', rotate: true, details });
  reply({ ...last(), status: 'cancelled' });
  expect(view.getByRole('checkbox', { checked: true })).toBe(checkbox);
  expect(view.getByDisplayValue(details.name)).toBeTruthy();
});

it('can edit and enable an imported provider without overwriting a multiline note', () => {
  const { view, last, reply } = setup();
  const details = { name: 'Imported', endpoint: '', model: '', auth: 'key', remark: null };
  const row = { name: details.name, id: 'one', active: false, canSwitch: true, details };
  reply({ ...last(), rows: [row] });
  fireEvent.click(view.getByTitle('Edit'));
  expect(view.queryByLabelText('Remark')).toBeNull();
  expect(view.getByText(/original note/i)).toBeTruthy();
  fireEvent.submit(view.getByRole('form'));
  expect(last()).toMatchObject({ action: 'update', id: 'one', rotate: false, details });
  reply({ ...last(), rows: [row] });
  fireEvent.click(view.getByRole('button', { name: 'Enable' }));
  expect(last()).toMatchObject({ action: 'switch', id: 'one', engine: 'codex' });
  reply({ ...last(), status: 'cancelled' });
  fireEvent.click(view.getByRole('button', { name: 'Enable' }));
  reply({ ...last(), rows: [{ ...row, active: true }] });
  expect(view.queryByRole('button', { name: 'Enable' })).toBeNull();
});

it('shows route and launch restrictions without blocking unrelated cards after a Claude conflict', () => {
  const { view, last, reply } = setup();
  const blocked = { name: 'Imported', id: 'one', active: false, canSwitch: false };
  reply({ ...last(), rows: [{ ...blocked, issue: 'invalidRoute' }] });
  expect(view.getByText(/model_provider/)).toBeTruthy();
  expect(view.getByRole('button', { name: 'Enable' }).matches(':disabled')).toBe(true);
  fireEvent.click(view.getByRole('tab', { name: /Claude/ }));
  const details = { name: 'Other', endpoint: '', model: '', auth: 'key', remark: '' };
  reply({ ...last(), revision: 'claude', rows: [
    { ...blocked, issue: 'launchSettings' },
    { name: details.name, id: 'two', active: false, canSwitch: true, details },
  ] });
  expect(view.getByText(/PATH/)).toBeTruthy();
  fireEvent.click(view.getAllByRole('button', { name: 'Enable' })[1]);
  expect(last()).toMatchObject({ action: 'switch', id: 'two', engine: 'claude' });
  reply({ ...last(), status: 'claudeConflict' });
  expect(view.getByRole('alert').textContent).toMatch(/settings.json/);
  expect(view.getByText('Other')).toBeTruthy();
  expect(view.getAllByTitle('Delete')[0].matches(':disabled')).toBe(false);
});

it('explains restrictions on each card and leaves only supported actions enabled', () => {
  const { view, last, reply } = setup();
  const read = last();
  const row = { name: 'Imported', id: 'one', active: false, canSwitch: false };
  reply({ ...read, rows: [{ ...row, issue: 'invalidEndpoint' }] });
  expect(view.getByText(/HTTPS/)).toBeTruthy();
  expect(view.getByRole('button', { name: 'Enable' }).hasAttribute('disabled')).toBe(true);
  expect(view.getByTitle('Edit').hasAttribute('disabled')).toBe(true);
  expect(view.getByTitle('Delete').hasAttribute('disabled')).toBe(false);
  expect(last()).toEqual(read);
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  const details = { name: row.name, endpoint: '', model: '', auth: 'key', remark: '' };
  reply({ ...last(), rows: [{ ...row, details }] });
  expect(view.getByText(/API key/)).toBeTruthy();
  expect(view.getByRole('button', { name: 'Enable' }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(view.getByTitle('Edit'));
  expect(view.getByRole('form')).toBeTruthy();
});

it('keeps the confirmed rows when local Codex settings conflict or a restriction is malformed', () => {
  const { view, last, reply } = setup();
  const details = { name: 'Imported', endpoint: '', model: '', auth: 'key', remark: '' };
  const row = { name: details.name, id: 'one', active: false, canSwitch: true, details };
  reply({ ...last(), rows: [row] });
  fireEvent.click(view.getByRole('button', { name: 'Enable' }));
  reply({ ...last(), status: 'codexConflict' });
  expect(view.getByRole('alert').textContent).toMatch(/current chat/);
  expect(view.getByRole('button', { name: 'Enable' }).matches(':disabled')).toBe(false);
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  reply({ ...last(), rows: [{ ...row, name: 'Invalid', details: undefined, issue: 'externalAuth' }] });
  expect(view.queryByText('Invalid')).toBeNull();
  expect(view.getByText('Imported')).toBeTruthy();
});

it('manages custom models per engine with the same storage used by chat and keeps failed edits', () => {
  const { view, last, reply } = setup();
  const read = last();
  reply({ ...read });
  fireEvent.click(view.getByRole('button', { name: 'Manage Models' }));
  const dialog = within(view.getByRole('dialog'));
  fireEvent.click(dialog.getByRole('button', { name: 'Add Model' }));
  const id = dialog.getByPlaceholderText(/Model ID/);
  fireEvent.change(id, { target: { value: 'bad id' } });
  fireEvent.click(dialog.getByText('Add'));
  expect(dialog.getByRole('alert')).toBeTruthy();
  expect(localStorage.getItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS)).toBeNull();
  fireEvent.change(id, { target: { value: 'my-codex' } });
  fireEvent.change(dialog.getByPlaceholderText(/500/), { target: { value: '300' } });
  fireEvent.click(dialog.getByText('Add'));
  expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS) ?? '[]')).toEqual([
    { id: 'my-codex', label: 'my-codex', contextWindowTokens: 300000 },
  ]);
  expect(last()).toEqual(read);
  fireEvent.click(dialog.getByRole('button', { name: 'Edit my-codex' }));
  fireEvent.change(dialog.getByPlaceholderText(/Model ID/), { target: { value: 'edited' } });
  localStorage.setItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS, '[]');
  fireEvent.click(dialog.getByText('Save'));
  expect(dialog.getByRole('alert')).toBeTruthy();
  expect(dialog.getByDisplayValue('edited')).toBeTruthy();
  expect(localStorage.getItem(STORAGE_KEYS.CODEX_CUSTOM_MODELS)).toBe('[]');
  fireEvent.click(dialog.getByText('Close'));
  fireEvent.click(view.getByRole('tab', { name: 'Claude Code' }));
  reply({ ...last() });
  fireEvent.click(view.getByRole('button', { name: 'Manage Models' }));
  fireEvent.click(view.getByRole('button', { name: 'Add Model' }));
  expect(view.queryByPlaceholderText(/500/)).toBeNull();
  fireEvent.change(view.getByPlaceholderText(/Model ID/), { target: { value: 'mine' } });
  fireEvent.click(within(view.getByRole('form')).getByText('Add'));
  expect(localStorage.getItem(STORAGE_KEYS.CLAUDE_CUSTOM_MODELS)).toContain('mine');
  fireEvent.click(view.getByRole('button', { name: 'Delete mine' }));
  expect(localStorage.getItem(STORAGE_KEYS.CLAUDE_CUSTOM_MODELS)).toBe('[]');
});

it('rejects a Claude-only native card in a Codex response and preserves the confirmed rows', () => {
  const { view, last, reply } = setup();
  reply({ ...last(), rows: [{ id: 'one', name: 'Existing', active: false }] });
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  reply({ ...last(), rows: [{ id: SPECIAL_PROVIDER_IDS.LOCAL_SETTINGS, name: 'Wrong', native: true, active: true }] });
  expect(view.getByRole('alert')).toBeTruthy();
  expect(view.queryByText('Codex CLI Login')).toBeNull();
  expect(view.getByText('Existing')).toBeTruthy();
});

it('does not overwrite a partially damaged custom list and reloads on reopening', () => {
  const { view, last, reply } = setup();
  reply({ ...last() });
  const key = STORAGE_KEYS.CODEX_CUSTOM_MODELS;
  const damaged = JSON.stringify([{ id: 'first', label: 'first' }, { broken: true }]);
  localStorage.setItem(key, damaged);
  const manage = view.getByRole('button', { name: 'Manage Models' });
  fireEvent.click(manage);
  fireEvent.click(view.getByRole('button', { name: 'Delete first' }));
  expect(view.getByRole('alert')).toBeTruthy();
  expect(localStorage.getItem(key)).toBe(damaged);
  expect(view.getByText('first')).toBeTruthy();
  fireEvent.click(view.getByText('Close'));
  localStorage.setItem(key, '[]');
  fireEvent.click(manage);
  expect(view.queryByText('first')).toBeNull();
  expect(view.queryByRole('alert')).toBeNull();
});
