import { act, fireEvent, render } from '@testing-library/react';
import './testPage';
import HooksSection from '../webview/src/components/settings/HooksSection';
import { isRecord } from './pageState';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const location = '/P/.claude/settings.json';
const source = {
  provider: 'claude', scope: 'PROJECT', location, format: 'settings-json', readOnly: false,
  revision: 'version-one', validationIssues: [], exists: true,
};
const item = {
  ...source, sourceId: 'first', rawLocation: location, enabled: true, toggleSupported: false,
  managedToggleSupported: true, editSupported: true, schemaVersion: 1, event: 'PreToolUse',
  command: 'fixture', extensions: {}, nativeStateRevision: 'none', managedKey: 'PreToolUse/0',
};

function request(event: string) {
  const line = vi.mocked(window.sendToJava!).mock.calls.filter(([text]) => text.startsWith(event + ':')).at(-1)?.[0];
  if (!line) throw new Error('Missing ' + event);
  const data: unknown = JSON.parse(line.slice(event.length + 1));
  if (!isRecord(data) || typeof data.requestId !== 'string') throw new Error('No requestId');
  return data;
}

function reply(event: string, data: object) {
  act(() => window.onHookResult?.({ event, requestId: request(event).requestId, success: true, ...data }));
}

it('keeps hooks hidden by default, accepts matching source results only, and preserves drafts on failed save', () => {
  const view = render(<HooksSection />);
  reply('get_hooks', { items: [], sources: [source] });
  fireEvent.click(view.getByText('settings.hooks.viewSource'));
  fireEvent.click(view.getByText(location));
  reply('get_hook_source', { ...source, location: '/Q/other', content: 'wrong' });
  reply('get_hook_source', { ...source, content: '{"hooks":{"Stop":[]}}' });
  expect(view.queryByRole('textbox', {name: 'settings.hooks.sourceEditor'})).toBeNull();
  fireEvent.click(view.getByText('settings.hooks.revealSource'));
  const field = view.getByRole('textbox', {name: 'settings.hooks.sourceEditor'});
  expect(field.textContent || (field instanceof HTMLTextAreaElement && field.value)).toContain('Stop');
  fireEvent.change(field, { target: { value: '{"hooks":{}}' } });
  const save = view.getByRole('button', {name: 'settings.hooks.save'});
  expect(save.hasAttribute('disabled')).toBe(true);
  fireEvent.click(view.getByText('settings.hooks.reviewChanges'));
  fireEvent.click(save);
  expect(request('save_hook_source')).toMatchObject({location, expectedRevision: 'version-one', content: '{"hooks":{}}'});
  reply('save_hook_source', { success: false, errorCode: 'HOOK_REVISION_CONFLICT' });
  expect(view.getByText('settings.hooks.conflictTitle')).toBeTruthy();
  expect(field instanceof HTMLTextAreaElement && field.value).toBe('{"hooks":{}}');
  expect(view.queryByText('settings.hooks.restore')).toBeNull();
});

it('keeps toggles pending until refresh and cancels native confirmations on unmount', () => {
  const view = render(<HooksSection />);
  reply('get_hooks', { items: [item], sources: [source] });
  const toggle = view.getByLabelText('settings.hooks.disable');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-pressed')).toBe('true');
  expect(request('toggle_hook')).toMatchObject({ location, enabled: false, sourceId: 'first' });
  const target = {sourceId: 'first', location, enabled: false};
  const initial = request('get_hooks').requestId;
  reply('toggle_hook', { ...target, sourceId: 'different' });
  expect(request('get_hooks').requestId).toBe(initial);
  reply('toggle_hook', target);
  expect(request('get_hooks').requestId !== initial).toBe(true);
  reply('get_hooks', { items: [{...item, enabled: false}], sources: [source] });
  fireEvent.click(view.getByLabelText('settings.hooks.enable'));
  const pending = request('toggle_hook').requestId;
  view.unmount();
  expect(request('cancel_hook_operation').requestId).toBe(pending);
  expect(window.onHookResult).toBeUndefined();
});
