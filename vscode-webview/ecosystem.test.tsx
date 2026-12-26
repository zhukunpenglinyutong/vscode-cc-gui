import { act, fireEvent, render } from '@testing-library/react';
import { Providers } from './testPage';
import SettingsCenter from './SettingsCenter';
import { CodexSkillsProvider } from '../webview/src/contexts/CodexSkillsContext';
import { dollarCommandProvider, rememberNativeCodexSkill, selectedCodexSkillInputs } from '../webview/src/components/ChatInputBox/providers/dollarCommandProvider';
import EcosystemSettings from './EcosystemSettings';
import { isRecord } from './pageState';

vi.mock('../webview/src/i18n/config', () => ({ default: { t: (key: string) => key } }));
vi.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue: string }) => opts?.defaultValue ?? new Map([['common.delete', 'Delete'], ['chat.refresh', 'Refresh'], ['common.edit', 'Edit']]).get(key) ?? key,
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
      type: 'ecosystem_settings_result', requestId: request().requestId, success: true,
      ...(request().includeProject === true && { project: { version:'other-scope', rows:[] } }), ...data,
    }
  })));
}

it('cancelling settings search keeps the editor and its original write revision', async () => {
  const view = render(<SettingsCenter currentProvider="claude" />, { wrapper: Providers });
  fireEvent.click(await view.findByRole('button', { name:'settings.agents' }));
  await view.findByText('settings.agents', { selector:'h3' });
  const before = request();
  reply({ rows:[{id:'A', name:'First', body:'draft'}], version:'original' });
  fireEvent.click(view.getByRole('button', { name:'First', expanded:false }));
  fireEvent.click(view.getByRole('button', { name:'Edit' }));
  fireEvent.change(view.getByDisplayValue('draft'), { target:{value:'unsaved'} });
  fireEvent.keyDown(document, { key:'k', ctrlKey:true });
  const search = view.getByRole('searchbox', { name:'preview.search' });
  fireEvent.change(search, { target:{value:'Ctrl Enter'} });
  expect(view.queryByRole('button', { name:'Save' })).toBeNull();
  fireEvent.keyDown(search, { key:'Escape' });
  expect(request()).toEqual(before);
  fireEvent.click(view.getByText('Save'));
  expect(request()).toMatchObject({ action:'edit', version:'original', id:'A', body:'unsaved' });
  reply({ success:false, error:'conflict' });
  expect(view.getByDisplayValue('unsaved')).toBeTruthy();
});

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

it('collapses enabled MCP entries independently without changing the configuration', () => {
  const view = render(<EcosystemSettings tab="mcp" currentProvider="codex" />);
  reply({ rows: [{ id:'a', name:'Alpha', enabled:true }, { id:'b', name:'Beta', enabled:false }], version:'one' });
  const before = request();
  fireEvent.click(view.getByRole('button', { name: /mcp.statusUnknown/, expanded: true }));
  expect(view.queryByRole('switch', { name:'Alpha' })).toBeNull();
  expect(view.getByRole('switch', { name:'Beta' }).getAttribute('aria-checked')).toBe('false');
  expect(request()).toEqual(before);
});

it('market selection opens a draft and unmount revokes a pending request', async () => {
  const view = render(<EcosystemSettings tab="mcp" currentProvider="codex" />);
  expect(request()).toMatchObject({ engine: 'codex', scope: 'global' });
  reply({ rows: [], version: 'one' });
  fireEvent.click(view.getByRole('button', { name: 'mcp.add' }));
  fireEvent.click(await view.findByText('Marketplace'));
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
  fireEvent.click(view.getByRole('button', { name: 'settings.lists.import' }));
  fireEvent.click(await view.findByText('skills.importGlobalSkill'));
  const field = view.container.querySelector('input[type="file"]');
  if (!field) throw new Error('missing import');
  await act(async () => { fireEvent.change(field, { target: { files: [new File(['local sample'], 'SKILL.md')] } }); });
  expect(view.getByDisplayValue('local sample')).toBeTruthy();
  expect(request().action).toBe('list');
});

it('keeps skill switches named and unchanged until the host confirms the selected scope', () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="claude" />);
  const rows = [{ id: 'a', name: 'review', enabled: true }, { id: 'b', name: 'design', enabled: false }];
  reply({ version: 'v', rows: [], project: { version: 'p', rows } });
  const before = request();
  fireEvent.click(view.getByRole('button', { name: /skills.local/, pressed: false }));
  expect(view.getByRole('button', { name: /skills.local/, pressed: true })).toBeTruthy();
  expect(request()).toEqual(before);
  fireEvent.change(view.getByRole('searchbox'), { target: { value: 'Rev' } });
  expect(view.queryByText('design')).toBeNull();
  const toggle = view.getByRole('switch', { name: 'review' });
  fireEvent.click(toggle);
  expect(request()).toMatchObject({ action: 'toggle', id: 'a', enabled: false, scope: 'project', version: 'p' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(toggle.hasAttribute('disabled')).toBe(true);
  reply({ success: false, error: 'cancelled' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  fireEvent.click(toggle);
  reply({ version: 'v', rows: [], project: { version: 'q', rows: [{ ...rows[0], enabled: false }, rows[1]] } });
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

it('never retargets an open Skills draft after a workspace change', async () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="claude" />);
  reply({ version: 'one', rows: [] });
  fireEvent.click(view.getByRole('button', { name: 'settings.lists.import' }));
  fireEvent.click(await view.findByText('skills.importGlobalSkill'));
  fireEvent.change(view.getByPlaceholderText('example-name'), { target: { value: 'private-draft' } });
  act(() => { window.dispatchEvent(new Event('ccgui-binding')); });
  reply({ version: 'two', rows: [] });
  expect(view.getByDisplayValue('private-draft')).toBeTruthy();
  expect(view.getByRole('alert')).toBeTruthy();
});

function nativeSkillReply(rows: object[], requestId = request('codex_native_list_skills').requestId) {
  act(() => window.dispatchEvent(new CustomEvent('codex-native-data', {
    detail: { requestType: 'codex_native_list_skills', requestId, data: [{ skills: rows }] },
  })));
}

const runtimeEvent = (detail: object) => act(async () => {
  window.dispatchEvent(new CustomEvent('codex-runtime-event', { detail }));
});

it('keeps unrelated native skills when disabling another skill restarts the runtime', async () => {
  const view = render(<CodexSkillsProvider provider="codex" sessionId="current">
    <EcosystemSettings tab="skills" currentProvider="codex" />
  </CodexSkillsProvider>);
  const local = { id: 'local', name: 'demo', skillPath: '/home/.agents/skills/demo/SKILL.md', enabled: true };
  const other = { name: 'read-only', path: '/home/.codex/skills/.system/other/SKILL.md', scope: 'user' };
  const before = request('codex_native_list_skills').requestId;
  const ready = { kind: 'runtimeStateChanged', payload: { state: 'ready' } };
  await runtimeEvent(ready);
  expect(request('codex_native_list_skills').requestId).toBe(before);
  reply({ version: 'one', rows: [local] });
  nativeSkillReply([{ name: local.name, path: local.skillPath, enabled: true, scope: 'user' }, other]);
  expect(view.getByText(other.name)).toBeTruthy();
  fireEvent.click(view.getByRole('switch', { name: local.name }));
  reply({ version: 'two', rows: [{ ...local, enabled: false }] });
  const during = request('codex_native_list_skills').requestId;
  expect(during === before).toBe(false);
  for (const state of ['draining', 'stopped', 'reset', 'starting', 'initializing']) {
    await runtimeEvent(state === 'reset' ? { kind: 'runtimeReset' } : { kind: 'runtimeStateChanged', payload: { state } });
  }
  expect(request('codex_native_list_skills').requestId).toBe(during);
  await runtimeEvent(ready);
  const after = request('codex_native_list_skills').requestId;
  expect(after === during).toBe(false);
  await runtimeEvent(ready);
  await runtimeEvent({ kind: 'runtimeReconnected' });
  expect(request('codex_native_list_skills').requestId).toBe(after);
  nativeSkillReply([{ name: 'stale', path: '/old' }], during);
  expect(view.queryByText('stale')).toBeNull();
  nativeSkillReply([other], after);
  expect(view.getByRole('switch', { name: local.name }).getAttribute('aria-checked')).toBe('false');
  expect(view.queryByText(other.name)).toBeTruthy();
  expect((await dollarCommandProvider('', new AbortController().signal)).map(row => row.label)).toEqual(['$read-only']);
});

it.each([true, false])('retires stale native paths after a Codex supplier switch (busy=%s)', async busy => {
  const snapshot = (supplierId: string, bindingToken: string, busy = false, provider = 'codex') => act(async () => {
    window.dispatchEvent(new CustomEvent('session-supplier-snapshot', {
      detail: { provider, supplierId, bindingToken, busy },
    }));
  });
  const view = render(<CodexSkillsProvider provider="codex" sessionId="current">
    <EcosystemSettings tab="skills" currentProvider="codex" />
  </CodexSkillsProvider>);
  reply({ version: 'one', rows: [] });
  await snapshot('first', 'a');
  const first = request('codex_native_list_skills').requestId;
  const previous = { name: 'previous', path: '/old/SKILL.md', scope: 'user' };
  nativeSkillReply([previous], first);
  const [choice] = await dollarCommandProvider('', new AbortController().signal);
  expect(rememberNativeCodexSkill(choice)).toBe(true);
  await snapshot('first', 'renewed');
  await snapshot('unrelated', 'c', false, 'claude');
  expect(request('codex_native_list_skills').requestId).toBe(first);
  expect(selectedCodexSkillInputs('$previous')).toHaveLength(1);
  expect(view.getByText(previous.name)).toBeTruthy();
  fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
  reply({ version: 'two', rows: [] });
  const pending = request('codex_native_list_skills').requestId;
  expect(pending === first).toBe(false);
  await snapshot('second', 'b', busy);
  expect(selectedCodexSkillInputs('$previous')).toEqual([]);
  expect(rememberNativeCodexSkill(choice)).toBe(false);
  expect(view.queryByText(previous.name)).toBeNull();
  if (busy) {
    fireEvent.click(view.getByRole('button', { name: 'Refresh' }));
    reply({ version: 'three', rows: [] });
    expect(view.queryByText('skills.refreshed')).toBeNull();
    await runtimeEvent({ payload: { method: 'skills/changed' } });
    expect(request('codex_native_list_skills').requestId).toBe(pending);
    await snapshot('second', 'b');
  }
  const next = request('codex_native_list_skills').requestId;
  expect(next === pending).toBe(false);
  await snapshot('second', 'b');
  expect(request('codex_native_list_skills').requestId).toBe(next);
  nativeSkillReply([{ name: 'current', path: '/new/SKILL.md', scope: 'user' }]);
  nativeSkillReply([previous], pending);
  expect(view.queryByText(previous.name)).toBeNull();
  expect((await dollarCommandProvider('', new AbortController().signal)).map(row => row.label)).toEqual(['$current']);
});

it('shows the shared Skills list and keeps the preview inside expanded rows', () => {
  const view = render(<EcosystemSettings tab="skills" currentProvider="claude" />);
  expect(request()).toMatchObject({ includeProject: true, scope: 'global' });
  reply({ version:'g', rows:[{ id:'global', name:'Same', enabled:true }],
    project: { version:'p', rows:[{ id:'project', name:'Same', enabled:false }] } });
  const panel = view.container.querySelector('.skills-settings-section');
  expect(panel?.querySelectorAll('article.skill-card')).toHaveLength(2);
  expect(panel?.querySelector('[data-preview]')).toBeNull();
  expect(panel?.querySelector('footer')).toBeTruthy();
  const head = view.getAllByRole('button', {name: 'Same', expanded: false})[0];
  fireEvent.click(head);
  expect(panel?.querySelector('.skill-card [data-preview=skill]')).toBeTruthy();
  fireEvent.click(view.getAllByRole('switch')[0]);
  expect(request()).toMatchObject({ action:'toggle', scope:'project', version:'p', id:'project', enabled:true });
  reply({ success:false, error:'cancelled' });
  expect(head.getAttribute('aria-expanded')).toBe('true');
  expect(view.getAllByRole('switch')[0].getAttribute('aria-checked')).toBe('false');
});

it('groups by the native server status and keeps disabled and unknown servers separate', () => {
  const view = render(<EcosystemSettings tab="mcp" currentProvider="codex" />);
  reply({ version: 'v', rows: [{ id: 'a', name: 'Alpha', enabled:true }, { id:'b', name:'Beta', enabled:false },
    { id:'c', name:'Other', enabled:true }] });
  const requestType = 'codex_native_mcp_status';
  act(() => window.dispatchEvent(new CustomEvent('codex-native-data', { detail: {
    requestType, requestId: request(requestType).requestId,
    data: [{ name:'Alpha', runtimeStatus:'connected', tools:['hello'] }, { name:'Beta', runtimeStatus:'connected' }],
  } })));
  expect(view.container.querySelectorAll('article.server-card')).toHaveLength(3);
  expect(view.getByText('mcp.statusUnknown')).toBeTruthy();
  expect(view.getByText('mcp.disabled')).toBeTruthy();
  expect(view.container.querySelector('[data-preview]')).toBeNull();
  fireEvent.change(view.getByRole('searchbox'), {target:{value:'hello'}});
  expect(view.container.querySelectorAll('.server-card')).toHaveLength(1);
  fireEvent.click(view.getByText('Alpha'));
  expect(view.container.querySelector('.server-card [data-preview=mcp]')).toBeTruthy();
  expect(request().action).toBe('list');
});

it('never reuses a global grant for a failed project or accepts a malformed refresh', () => {
  const view = render(<EcosystemSettings tab="mcp" currentProvider="claude" />);
  reply({ version: 'g', rows: [{ id: 'a', name: 'Alpha', enabled: true }], project: { error: 'unsafe' } });
  expect(view.getByRole('alert')).toBeTruthy();
  const toggle = view.getByRole('switch', { name: 'Alpha' });
  fireEvent.click(toggle);
  expect(request()).toMatchObject({ version: 'g', action: 'toggle', scope: 'global' });
  reply({ success: false, error: 'cancelled' });
  fireEvent.click(view.getByRole('button', { name: 'mcp.refreshStatus' }));
  reply({ version: 'b', rows: [{ id: 'b', name: 'Invalid' }] });
  expect(view.queryByText('Invalid')).toBeNull();
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(toggle.hasAttribute('disabled')).toBe(true);
});
