import { act, fireEvent, render } from '@testing-library/react';
import '../webview/src/i18n/config';
import { sent } from './testPage';
import BasicSettings from './BasicSettings';
import { isRecord } from './pageState';

const font = { mode: 'followEditor', effectiveMode: 'followEditor', fontFamily: 'Mono', fontSize: 13, lineSpacing: 20 };
const values = {
  uiFontConfig: font, codeFontConfig: font, editorFontConfig: font, ideTheme: 'dark', language: '',
  sendShortcut: 'enter', streamingEnabled: true, selectionActionsEnabled: false, autoOpenFileEnabled: false, loadHistoryOnStartup: true,
  historyLoadTimeoutSeconds: 20, permissionDialogTimeoutSeconds: 300, statusBarWidgetEnabled: true,
  commitGenerationEnabled: false, sessionGitRepositoryMatchingEnabled: true, nodePath: '/old/node', minNodeVersion: 20,
  claudeConfigDir: '', claudeCliPath: '', workingDirectory: '/project',
};

function setup() {
  const view = render(<BasicSettings currentProvider="claude" />);
  function last() {
    const raw = sent.mock.calls.filter(([line]) => line.startsWith('basic_settings:')).at(-1)?.[0];
    if (!raw) throw Error('Missing request');
    const item: unknown = JSON.parse(raw.slice(raw.indexOf(':') + 1));
    if (!isRecord(item)) throw Error('Malformed request');
    return item;
  }
  function reply(fields: Record<string, unknown>) {
    act(() => { window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'basic_settings_result', ok: true, values, revision: 'first', ...fields },
    })); });
  }
  const read = last();
  expect(read.key).toBe('read');
  reply({ ...read, revision: 'first' });
  return { view, last, reply };
}

it('G7 keeps session cwd read-only and preserves environment drafts across conflicts', () => {
  const { view, last, reply } = setup();
  fireEvent.click(view.getByText('Environment'));
  expect(view.getByDisplayValue('/project').hasAttribute('readonly')).toBe(true);
  fireEvent.change(view.getByDisplayValue('/old/node'), { target: { value: '/new/node' } });
  fireEvent.click(view.getAllByText('Save')[0]);
  const save = last();
  expect(save).toMatchObject({ key: 'nodePath', value: '/new/node', revision: 'first' });
  reply({ ...save, requestId: 'stale', ok: false });
  expect(view.queryByRole('alert')).toBeNull();
  reply({ ...save, ok: false, reason: 'conflict' });
  const refresh = view.getByRole('alert').querySelector('button');
  if (!refresh) throw Error('Missing refresh button');
  fireEvent.click(refresh);
  reply({ ...last(), revision: 'fresh' });
  expect(view.getByDisplayValue('/new/node')).toBeTruthy();
  fireEvent.click(view.getAllByText('Save')[0]);
  expect(last().revision).toBe('fresh');
  reply({ ...last(), values: { ...values, nodePath: '/resolved/node' } });
  expect(view.getByDisplayValue('/resolved/node')).toBeTruthy();
});

it('G7 applies only host-confirmed behavior changes and aborts dialogs on unmount', () => {
  const { view, last, reply } = setup();
  fireEvent.click(view.getByText('Behavior'));
  expect(view.container.querySelector('.codicon-git-commit')).toBeNull();
  const button = view.getByRole('button', { name: /^(Ctrl|⌘) Enter$/ });
  fireEvent.click(button);
  const save = last();
  expect(save).toMatchObject({ key: 'sendShortcut', value: 'cmdEnter', revision: 'first' });
  expect(button.getAttribute('aria-pressed')).toBe('false');
  reply({ ...save, key: 'language', values: { ...values, sendShortcut: 'cmdEnter' } });
  expect(button.getAttribute('aria-pressed')).toBe('false');
  reply({ ...save, values: { ...values, sendShortcut: 'cmdEnter' } });
  expect(button.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(view.getByText('Environment'));
  fireEvent.click(view.getAllByText('Save')[0]);
  const path = last();
  view.unmount();
  expect(window.sendToJava).toHaveBeenCalledWith('basic_settings:' + JSON.stringify({ key: 'cancel', requestId: path.requestId }));
});

it('keeps history preferences in Behavior and retains the confirmed timeout on failure', () => {
  const { view, last, reply } = setup();
  fireEvent.click(view.getByText('Behavior'));
  expect(view.getByLabelText('Restore chats on startup')).toHaveProperty('checked', true);
  expect(view.getByLabelText('Find chats across folders')).toHaveProperty('checked', true);
  const timeout = view.getByLabelText('Session History Load Timeout');
  fireEvent.change(timeout, { target: { value: '45' } });
  fireEvent.blur(timeout);
  const save = last();
  expect(save).toMatchObject({ key: 'historyLoadTimeoutSeconds', value: 45, revision: 'first' });
  reply({ ...save, ok: false, reason: 'conflict' });
  expect(timeout).toHaveProperty('value', '20');
  expect(view.getByRole('alert')).toBeTruthy();
});

it('G7 applies appearance locally and keeps permission timeout unchanged on failed receipt', () => {
  const { view, last, reply } = setup();
  fireEvent.click(view.getByRole('combobox', { name: 'Theme' }));
  fireEvent.click(view.getByRole('option', { name: 'Light' }));
  expect(document.documentElement.getAttribute('data-theme')).toBe('light');
  expect(localStorage.getItem('theme')).toBe('light');
  fireEvent.click(view.getByText('Behavior'));
  const timeout = view.getByDisplayValue('300');
  fireEvent.change(timeout, { target: { value: '45' } });
  fireEvent.blur(timeout);
  const change = last();
  expect(change).toMatchObject({ key: 'permissionDialogTimeoutSeconds', value: 45 });
  expect(view.getByDisplayValue('300')).toBeTruthy();
  reply({ ...change, ok: false, reason: 'failed' });
  expect(view.getByDisplayValue('300')).toBeTruthy();
  expect(view.getByRole('alert')).toBeTruthy();
});

it('offers Follow VS Code and waits for the host before replacing a manual selection', () => {
  localStorage.setItem('languageSelectionMode', 'manual');
  const { view, last, reply } = setup();
  const language = view.getByRole('combobox', { name: 'Language' });
  fireEvent.click(language);
  fireEvent.click(view.getByRole('option', { name:'Follow VS Code' }));
  expect(last()).toMatchObject({key:'language',value:''});
  expect(language.textContent).toBe('English');
  reply({...last(), ok:false, reason:'conflict'});
  expect(language.textContent).toBe('English');
  expect(localStorage.getItem('languageSelectionMode')).toBe('manual');
});

it('shares the confirmed streaming preference with the quick menu and preserves it on conflict', async () => {
  const { StreamingOption } = await import('./QuickSettings');
  const view = render(<StreamingOption label="Stream" preview="stream" defaultChecked onMouseEnter={() => {}} />);
  const latest = () => {
    const raw = sent.mock.calls.at(-1)?.[0] ?? '';
    expect(raw).toMatch(/^basic_settings:/);
    const item: unknown = JSON.parse(raw.slice(raw.indexOf(':') + 1));
    if (!isRecord(item)) throw Error('Malformed request');
    return item;
  };
  const confirm = (fields: object) => act(() => {
    window.dispatchEvent(new MessageEvent('message', {
      data: { type: 'basic_settings_result', values, ok: true, ...fields },
    }));
  });
  confirm({ ...latest(), revision: 'r' });
  const toggle = view.getByRole('switch');
  fireEvent.click(toggle);
  const save = latest();
  expect(save).toMatchObject({ key: 'streamingEnabled', revision: 'r', value: false });
  confirm({ ...save, requestId: 'other', values: { ...values, streamingEnabled: false } });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  confirm({ ...save, ok: false, reason: 'conflict' });
  expect(toggle.getAttribute('aria-checked')).toBe('true');
  expect(toggle.hasAttribute('disabled')).toBe(true);
});

it('uses the workspace CodeLens value, waits for the matching result and follows native changes', () => {
  const { view, last, reply } = setup();
  fireEvent.click(view.getByText('Behavior'));
  const toggle = view.getByRole('checkbox', { name: /CodeLens/ });
  expect(toggle).toHaveProperty('checked', false);
  expect(window.onSelectionFloatingToolbarChanged).toBeUndefined();
  fireEvent.click(toggle);
  const write = last();
  expect(write).toMatchObject({ key: 'selectionActionsEnabled', revision: 'first', value: true });
  expect(toggle).toHaveProperty('checked', false);
  const updated = { ...values, selectionActionsEnabled: true };
  reply({ ...write, requestId: 'old', values: updated });
  expect(toggle).toHaveProperty('checked', false);
  reply({ ...write, values: updated });
  expect(toggle).toHaveProperty('checked', true);
  act(() => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'basic_settings_changed' } })); });
  expect(last().key).toBe('read');
  reply({ ...last(), values, revision: 'native' });
  expect(toggle).toHaveProperty('checked', false);
  fireEvent.click(toggle);
  expect(last().revision).toBe('native');
  reply({ ...last(), ok: false, reason: 'failed' });
  expect(toggle).toHaveProperty('checked', false);
  expect(view.getByRole('alert')).toBeTruthy();
});
