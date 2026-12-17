import { act, fireEvent, render } from '@testing-library/react';
import './testPage';
import EcosystemSettings from './EcosystemSettings';
import { isRecord } from './pageState';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue: string }) => opts?.defaultValue ?? key,
    i18n: { language: 'en' },
  })
}));

function request() {
  const line = vi.mocked(window.sendToJava!).mock.calls.at(-1)?.[0];
  if (!line?.startsWith('ecosystem_settings:')) throw new Error('missing request');
  const value: unknown = JSON.parse(line.slice('ecosystem_settings:'.length));
  if (!isRecord(value)) throw new Error('invalid request');
  return value;
}
function reply(data: object) {
  act(() => window.dispatchEvent(new MessageEvent('message', {
    data: {
      type: 'ecosystem_settings_result', requestId: request().requestId, success: true, ...data,
    }
  })));
}

it('matches catalog replies and protects drafts from delayed or failed writes', () => {
  const view = render(<EcosystemSettings tab="agents" currentProvider="claude" />);
  const stale = request().requestId;
  reply({ rows: [{ id: 'A', name: 'First', body: 'draft' }], version: 'one' });
  fireEvent.click(view.getByText('Edit'));
  fireEvent.change(view.getByDisplayValue('draft'), { target: { value: 'review' } });
  fireEvent.click(view.getByText('Save'));
  expect(request()).toMatchObject({ action: 'edit', version: 'one', id: 'A', body: 'review' });
  reply({ requestId: stale, rows: [], version: 'two' });
  reply({ success: false, error: 'conflict' });
  expect(view.getByDisplayValue('review')).toBeTruthy();
  expect(view.getByRole('alert')).toBeTruthy();
});

it('market selection opens a draft and unmount revokes a pending request', () => {
  const view = render(<EcosystemSettings tab="mcp" currentProvider="codex" />);
  expect(request()).toMatchObject({ engine: 'codex', scope: 'global' });
  reply({ rows: [], version: 'one' });
  fireEvent.click(view.getByText('Marketplace'));
  reply({ market: [{ id: 'a', name: 'sample', body: '{"command":"local"}' }] });
  fireEvent.click(view.getByText('sample'));
  expect(request().action).toBe('market');
  fireEvent.click(view.getByText('Save'));
  const id = request().requestId;
  view.unmount();
  expect(request()).toMatchObject({ action: 'cancel', target: id });
});

it('imports local skill text into an unsaved draft only, with browsing hidden offline', async () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="claude" />);
  reply({ version: 'v', rows: [], online: false });
  expect(view.queryByText(/Browse online/)).toBeNull();
  fireEvent.click(view.getByText('+ Add'));
  const field = view.container.querySelector('input[type="file"]');
  if (!field) throw new Error('missing import');
  await act(async () => { fireEvent.change(field, { target: { files: [new File(['local sample'], 'SKILL.md')] } }); });
  expect(view.getByDisplayValue('local sample')).toBeTruthy();
  expect(request().action).toBe('list');
});
