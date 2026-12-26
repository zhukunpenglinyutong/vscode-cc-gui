import { act, fireEvent, render } from '@testing-library/react';
import '../webview/src/i18n/config';
import { Providers, sent } from './testPage';
import AdvancedSettings from './AdvancedSettings';
import SettingsView from '../webview/src/components/settings';
import { isRecord } from './pageState';

function last() {
  const raw = sent.mock.calls.filter(([line]) => line.startsWith('advanced_settings:')).at(-1)?.[0];
  if (!raw) throw Error('Missing request');
  const item: unknown = JSON.parse(raw.slice(raw.indexOf(':')+1));
  if (!isRecord(item)) throw Error('Invalid payload');
  return item;
}

function reply(fields:Record<string,unknown>) {
  act(()=>{ window.dispatchEvent(new MessageEvent('message',{data:{
    ...last(),type:'advanced_settings_result',ok:true,revision:'r',...fields,
  }})); });
}

it('retains both drafts on conflict and only acknowledges matching receipts',()=>{
  const view=render(<AdvancedSettings tab="commit" currentProvider="claude" />);
  const values={provider:null,effectiveProvider:'codex',models:{claude:'claude-sonnet-5',codex:'gpt-5.5'},
    globalPrompt:'one',projectPrompt:'two'};
  reply({values});
  fireEvent.change(view.getByDisplayValue('one'),{target:{value:'my draft'}});
  fireEvent.change(view.getByDisplayValue('two'),{target:{value:'other draft'}});
  fireEvent.click(view.getAllByText('Save')[0]);
  expect(last()).toMatchObject({key:'global',value:'my draft',revision:'r'});
  reply({values,requestId:'wrong'});
  expect(view.queryByRole('status')).toBeNull();
  reply({ok:false,reason:'conflict'});
  expect(view.getByRole('alert')).toBeTruthy();
  fireEvent.click(view.getByText('Refresh'));
  reply({values,revision:'r2'});
  expect(view.getByDisplayValue('my draft')).toBeTruthy();
  expect(view.getByDisplayValue('other draft')).toBeTruthy();
  fireEvent.click(view.getAllByText('Save')[0]);
  expect(last().revision).toBe('r2');
  reply({values:{...values,globalPrompt:'my draft'}});
  expect(view.getByRole('status').textContent).toBe('Saved');
  expect(view.getByDisplayValue('other draft')).toBeTruthy();
  expect(sent.mock.calls.every(([line])=>line.startsWith('advanced_settings:'))).toBe(true);
});

it('cancels a pending Claude permission edit on tab change and leaves native channels isolated',()=>{
  const view=render(<AdvancedSettings tab="permissions" currentProvider="claude" />);
  reply({values:{allow:['Read'],ask:[],deny:[]}});
  fireEvent.change(view.getByDisplayValue('Read'),{target:{value:'Read\nEdit'}});
  fireEvent.click(view.getAllByText('Save')[0]);
  const request=last();
  expect(request).toMatchObject({key:'allow',value:['Read','Edit']});
  view.rerender(<AdvancedSettings tab="permissions" currentProvider="codex" codexSandboxSelection="read-only" />);
  expect(window.sendToJava).toHaveBeenCalledWith('advanced_settings:'+JSON.stringify({key:'cancel',requestId:request.requestId}));
  expect(view.queryByDisplayValue('Read')).toBeNull();
  expect(view.getAllByRole('radio').length).toBe(3);
  view.rerender(<AdvancedSettings tab="permissions" currentProvider="grok" />);
  expect(view.queryByRole('radio')).toBeNull();
  expect(sent).toHaveBeenCalledTimes(2);
});

it('keeps a failed permission edit in its labelled rule field', () => {
  const view = render(<AdvancedSettings tab="permissions" currentProvider="claude" />);
  reply({ values: { allow: ['Read'], ask: [], deny: ['Write'] } });
  const field = view.getByRole('textbox', { name: 'Ask' });
  fireEvent.change(field, { target: { value: 'Edit' } });
  fireEvent.click(view.getAllByText('Save')[1]);
  expect(last()).toMatchObject({ key: 'ask', value: ['Edit'] });
  reply({ ok: false, reason: 'conflict' });
  expect(view.getByRole('alert')).toBeTruthy();
  for (const value of ['Read', 'Edit', 'Write']) expect(view.getByDisplayValue(value)).toBeTruthy();
});

it('does not mount Codex Pet in the compatibility settings panel', async () => {
  const view = render(<SettingsView initialTab="other" currentProvider="codex" onClose={vi.fn()} />, { wrapper: Providers });
  expect(await view.findByText('Complete from input history')).toBeTruthy();
  expect(view.queryByText('Codex Pet')).toBeNull();
});

it('persists completion locally without asking a model or reading the history',()=>{
  const view=render(<AdvancedSettings tab="other" currentProvider="codex" />);
  expect(view.queryByText('Codex Pet')).toBeNull();
  fireEvent.click(view.getByRole('checkbox', { name: 'Complete from input history' }));
  expect(localStorage.getItem('historyCompletionEnabled')).toBe('false');
  expect(sent).toHaveBeenCalledTimes(0);
});

it('keeps history completion enabled when local storage refuses a change', () => {
  const view = render(<AdvancedSettings tab="other" currentProvider="codex" />);
  const checkbox = view.getByRole('checkbox');
  const write = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw new Error('unavailable'); });
  try {
    fireEvent.click(checkbox);
    expect(view.getByRole('alert')).toBeTruthy();
    expect(checkbox instanceof HTMLInputElement && checkbox.checked).toBe(true);
    expect(localStorage.getItem('historyCompletionEnabled')).toBeNull();
  } finally {
    write.mockRestore();
  }
});

it('shows the bundled WeChat QR and only opens project links on demand', async () => {
  const view = render(<AdvancedSettings tab="community" currentProvider="codex" />, { wrapper:Providers });
  const qr = await view.findByRole('img', {name:/WeChat/i});
  expect(qr.getAttribute('src')).toContain('wxq');
  expect(view.getByText(/Scan with WeChat/i)).toBeTruthy();
  expect(sent).toHaveBeenCalledTimes(0);
  expect(view.getByLabelText('CC GUI · VS Code').getAttribute('href')).toBe('https://github.com/zhukunpenglinyutong/vscode-cc-gui');
  expect(view.getByLabelText('CC GUI · JetBrains').getAttribute('href')).toContain('idea-claude-code-gui');
  await act(async () => { fireEvent.click(view.getByLabelText('Report an issue')); });
  expect(sent).toHaveBeenCalledWith('open_browser:https://github.com/zhukunpenglinyutong/vscode-cc-gui/issues');
});
