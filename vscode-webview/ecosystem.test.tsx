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
  fireEvent.click(view.getByRole('button', { name: 'First', expanded: false }));
  fireEvent.click(view.getByRole('button', { name: 'Edit' }));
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
  fireEvent.click(view.getByRole('button', { name: 'Add' }));
  const field = view.container.querySelector('input[type="file"]');
  if (!field) throw new Error('missing import');
  await act(async () => { fireEvent.change(field, { target: { files: [new File(['local sample'], 'SKILL.md')] } }); });
  expect(view.getByDisplayValue('local sample')).toBeTruthy();
  expect(request().action).toBe('list');
});

it('keeps skill switches named and unchanged until the host confirms the selected scope', () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="claude" />);
  reply({ version: 'v', rows: [] });
  fireEvent.click(view.getByRole('button', { name: 'Project' }));
  expect(request()).toMatchObject({ tab: 'skills', engine: 'claude', scope: 'project' });
  const rows = [{ id: 'a', name: 'review', enabled: true }, { id: 'b', name: 'design', enabled: false }];
  reply({ version: 'p', rows });
  fireEvent.click(view.getByRole('button', { name: 'Claude' }));
  expect(view.getByRole('button', { name: 'Project', pressed: true })).toBeTruthy();
  fireEvent.change(view.getByRole('searchbox', { name: 'Search by name' }), { target: { value: 'Rev' } });
  expect(view.queryByText('design')).toBeNull();
  const toggle = view.getByRole('switch', { name: 'review' });
  fireEvent.click(toggle);
  expect(request()).toMatchObject({ action: 'toggle', id: 'a', enabled: false, scope: 'project', version: 'p' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(view.getByRole('button', { name: 'Codex' }).hasAttribute('disabled')).toBe(true);
  reply({ success: false, error: 'cancelled' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  reply({ version: 'q', rows: [{ ...rows[0], enabled: false }, rows[1]] });
  expect(toggle.getAttribute('aria-checked')).toBe('false');
});

it('does not offer edit or delete for managed MCP servers', () => {
  const view = render(<EcosystemSettings tab="mcp" currentProvider="codex" />);
  reply({ version: 'v', rows: [{ id: 'a', name: 'managed', enabled: true, toggleable: false, editable: false, removable: false }] });
  expect(view.getByRole('switch', { name: 'managed' }).hasAttribute('disabled')).toBe(true);
  expect(view.queryByRole('button', { name: /Edit|Delete|Project/ })).toBeNull();
  expect(request().action).toBe('list');
});

it('keeps the expanded card after a cancelled removal and never retries on collapse', () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="codex" />);
  reply({ version: 'v', rows: [{ id: 'a', name: 'review', enabled: true, body: 'example' }] });
  const heading = view.getByRole('button', { name: 'review' });
  fireEvent.click(heading);
  const remove = view.getByRole('button', { name: 'Delete' });
  fireEvent.click(remove);
  expect(request()).toMatchObject({ engine: 'codex', tab: 'skills', action: 'delete', id: 'a', version: 'v' });
  expect(remove.hasAttribute('disabled')).toBe(true);
  reply({ success: false, error: 'cancelled' });
  expect(view.getByRole('alert')).toBeTruthy();
  expect(heading.getAttribute('aria-expanded')).toBe('true');
  fireEvent.click(heading);
  expect(view.queryByRole('button', { name: 'Delete' })).toBeNull();
  expect(window.sendToJava).toHaveBeenCalledTimes(2);
});
