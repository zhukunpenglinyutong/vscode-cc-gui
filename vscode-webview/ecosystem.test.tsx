import { act, fireEvent, render } from '@testing-library/react';
import './testPage';
import { CodexSkillsProvider } from '../webview/src/contexts/CodexSkillsContext';
import { dollarCommandProvider } from '../webview/src/components/ChatInputBox/providers/dollarCommandProvider';
import EcosystemSettings from './EcosystemSettings';
import { isRecord } from './pageState';

vi.mock('../webview/src/i18n/config', () => ({ default: { t: (key: string) => key } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue: string }) => opts?.defaultValue ?? key,
    i18n: { language: 'en' },
  })
}));

function request(type = 'ecosystem_settings') {
  const line = vi.mocked(window.sendToJava!).mock.calls.filter(([wire]) => wire.startsWith(type + ':')).at(-1)?.[0];
  if (!line) throw new Error('missing request');
  const value: unknown = JSON.parse(line.slice(type.length + 1));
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
  const view = render(<CodexSkillsProvider provider="codex" sessionId="current">
    <EcosystemSettings tab="skills" currentProvider="codex" />
  </CodexSkillsProvider>);
  const requestType = 'codex_native_list_skills';
  act(() => window.dispatchEvent(new CustomEvent('codex-native-data', {
    detail: { requestType, requestId: request(requestType).requestId, data: [] },
  })));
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
  expect(vi.mocked(window.sendToJava!).mock.calls.filter(([wire]) => wire.startsWith('ecosystem_settings:'))).toHaveLength(2);
});

it('only confirms a manual Claude refresh after a complete matching list, preserving rows on failure', () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="claude" />);
  const original = request().requestId;
  reply({ version: 'first', rows: [{ id: 'a', name: 'review', enabled: true }] });
  expect(view.queryByText('skills.refreshed')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  reply({ requestId: original, version: 'late', rows: [] });
  expect(view.queryByText('skills.refreshed')).toBeNull();
  reply({ success: false, error: 'failed' });
  expect(view.getByText('review')).toBeTruthy();
  expect(view.queryByText('skills.refreshed')).toBeNull();
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  reply({ version: 'empty', rows: [] });
  expect(view.queryByText('review')).toBeNull();
  expect(view.getByText('skills.refreshed')).toBeTruthy();
});

it('shares native Codex skills with completion, including read-only rows and confirmed disables', async () => {
  const view = render(<CodexSkillsProvider provider="codex" sessionId="current">
    <EcosystemSettings tab="skills" currentProvider="codex" />
  </CodexSkillsProvider>);
  const requestType = 'codex_native_list_skills';
  const native = (data: object) => act(() => window.dispatchEvent(new CustomEvent('codex-native-data', {
    detail: { requestType, requestId: request(requestType).requestId, ...data },
  })));
  const path = '/home/.agents/skills/demo/SKILL.md';
  const row = { id: 'local', name: 'demo', skillPath: path, enabled: true };
  const remote = { name: 'read-only', path: '/home/.codex/skills/.system/other/SKILL.md', scope: 'user' };
  const data = [{ skills: [{ path, name: 'demo', enabled: true, scope: 'user' }, remote] }];
  reply({ version: 'v', rows: [row] });
  native({ data });
  expect(view.getByRole('switch', { name: 'read-only' }).hasAttribute('disabled')).toBe(true);
  const initial = request(requestType).requestId;
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  reply({ version: 'v2', rows: [row] });
  expect(request(requestType).requestId === initial).toBe(false);
  expect(view.queryByText('skills.refreshed')).toBeNull();
  native({ requestId: initial, data: [] });
  expect(view.queryByText('skills.refreshed')).toBeNull();
  native({ data });
  expect(view.getByText('skills.refreshed')).toBeTruthy();
  const getLabels = async () => (await dollarCommandProvider('', new AbortController().signal)).map(s => s.label);
  fireEvent.click(view.getByRole('switch', { name: 'demo' }));
  expect(await getLabels()).toEqual(['$demo', '$read-only']);
  reply({ version: 'v3', rows: [{ ...row, enabled: false }] });
  native({ error: 'read failed' });
  expect(view.getByRole('alert')).toBeTruthy();
  expect(view.queryByText('skills.refreshed')).toBeNull();
  expect(await getLabels()).toEqual(['$read-only']);
  expect(view.getByRole('switch', { name: 'demo' }).getAttribute('aria-checked')).toBe('false');
});

it('drops prior workspace skills and ignores both late refresh results after switching projects', async () => {
  const view = render(<CodexSkillsProvider provider="codex" sessionId="current">
    <EcosystemSettings tab="skills" currentProvider="codex" />
  </CodexSkillsProvider>);
  const requestType = 'codex_native_list_skills';
  const deliver = (name: string, requestId = request(requestType).requestId) =>
    act(() => window.dispatchEvent(new CustomEvent('codex-native-data', {
      detail: { requestType, requestId, data: [{ skills: [{ name, path: '/user/' + name, scope: 'user' }] }] },
    })));
  reply({ version: 'one', rows: [] });
  deliver('first');
  expect(view.getByText('first')).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  const oldLocal = request().requestId;
  const oldNative = request(requestType).requestId;
  await act(async () => { window.dispatchEvent(new Event('ccgui-binding')); });
  expect(view.queryByText('first')).toBeNull();
  reply({ requestId: oldLocal, version: 'late', rows: [{ id: 'a', name: 'prior' }] });
  deliver('stale', oldNative);
  reply({ success: false, error: 'unauthorized' });
  deliver('current');
  expect(view.queryByText('prior')).toBeNull();
  expect(view.queryByText('stale')).toBeNull();
  expect(view.queryByText('skills.refreshed')).toBeNull();
  expect(view.getByRole('switch', { name: 'current' }).hasAttribute('disabled')).toBe(true);
  expect(view.getByRole('alert').textContent).toContain('Authorize');
});

it('never retargets an open Skills draft after a workspace change', () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="claude" />);
  reply({ version: 'one', rows: [] });
  fireEvent.click(view.getByRole('button', { name: 'Add' }));
  fireEvent.change(view.getByPlaceholderText('example-name'), { target: { value: 'private-draft' } });
  act(() => { window.dispatchEvent(new Event('ccgui-binding')); });
  reply({ version: 'two', rows: [] });
  expect(view.getByDisplayValue('private-draft')).toBeTruthy();
  expect(view.getByRole('alert')).toBeTruthy();
});
