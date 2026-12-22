import { Providers } from './testPage';
import { act, render, fireEvent, waitFor, within } from '@testing-library/react';
import App from '../webview/src/App';
import { isRecord } from './pageState';

const suppliers = [{ id:'one', name:'First', available:true }, { id:'two', name:'Second', available:true }];

async function claudePicker() {
  const outgoing = vi.fn<(line:string) => boolean>().mockReturnValue(true);
  window.sendToJava = outgoing;
  const view = render(<App />, { wrapper:Providers });
  await waitFor(() => expect(outgoing).toHaveBeenCalledWith(expect.stringMatching(/^get_session_suppliers:/)));
  const read = outgoing.mock.calls.map(([line]) => line).filter(line => line.startsWith('get_session_suppliers:')).at(-1);
  if (!read) throw new Error('Missing session supplier request');
  const request: unknown = JSON.parse(read.slice(read.indexOf(':') + 1));
  if (!isRecord(request)) throw new Error('Invalid session supplier request');
  const local = '__local_settings_json__';
  const reply = (ids: string[], defaultModel: string | null) => {
    const models = ids.map(id => ({ id, label:id, supports1MContext:true }));
    act(() => window.onSessionSuppliers?.(JSON.stringify({ ...request, sessionId:null, supplierId:local,
      bindingToken:'local', suppliers:[{ id:local, name:local, available:true }],
      modelCatalog:{ models, defaultModel, replaceBuiltInOptions:ids.length > 0 } })));
  };
  const writes = () => outgoing.mock.calls.map(([line]) => line).filter(line => line.startsWith('set_model:'));
  return { view, writes, reply };
}

it.each(['opus','sonnet'])('migrates built-in %s 5 after the current supplier confirms the catalog', async family => {
  const id = 'claude-' + family + '-5';
  window.__INITIAL_TAB_MODEL__ = id + '[1m]';
  try {
    const { view, writes, reply } = await claudePicker();
    expect(writes()).toEqual([]);
    reply([], null);
    await waitFor(() => expect(writes()).toEqual(['set_model:' + id + '-5[1m]']));
    fireEvent.click(view.getByTestId('model-config-trigger'));
    expect(view.getByTestId('model-option-' + id + '-5').classList.contains('selected')).toBe(true);
    fireEvent.click(view.getByTestId('model-option-' + id + '-6'));
    expect(writes().at(-1)).toBe('set_model:' + id + '-6[1m]');
  } finally {
    delete window.__INITIAL_TAB_MODEL__;
  }
});

it('keeps an explicit supplier model even when the picker also offers its successor', async () => {
  window.__INITIAL_TAB_MODEL__ = 'claude-sonnet-5[1m]';
  try {
    const { view, writes, reply } = await claudePicker();
    reply(['claude-sonnet-5-5','claude-sonnet-5'], 'claude-sonnet-5-5');
    fireEvent.click(view.getByTestId('model-config-trigger'));
    expect(view.getByTestId('model-option-claude-sonnet-5').classList.contains('selected')).toBe(true);
    expect(writes()).toEqual([]);
  } finally {
    delete window.__INITIAL_TAB_MODEL__;
  }
});

it('shows every local settings model in the Claude picker and permits selecting a non-default model', async () => {
  const { view, reply } = await claudePicker();
  const models = ['deepseek-v4-flash','doubao-seed-code','deepseek-v4-pro'];
  reply(models, 'doubao-seed-code');
  const picker = view.getByTestId('model-config-trigger');
  fireEvent.click(picker);
  for (const model of models) expect(view.getByTestId('model-option-' + model)).toBeTruthy();
  expect(view.queryByTestId('model-option-claude-sonnet-5-6')).toBeNull();
  fireEvent.click(view.getByTestId('model-option-deepseek-v4-pro'));
  await waitFor(() => expect(picker.textContent).toContain('deepseek-v4-pro'));
});

it.each(['claude','codex'])('binds only the %s configuration menu and ignores old or duplicate selections', async provider => {
  const outgoing = vi.fn<(line:string) => boolean>().mockReturnValue(true);
  window.sendToJava = outgoing;
  window.__INITIAL_TAB_PROVIDER__ = provider;
  const view = render(<App />, { wrapper:Providers });
  const lines = () => outgoing.mock.calls.map(([line]) => line).filter(line => /^(get_session_suppliers|set_session_supplier):/.test(line));
  const request = () => {
    const line = lines().at(-1) ?? '';
    const payload: unknown = JSON.parse(line.slice(line.indexOf(':') + 1));
    if (!isRecord(payload) || payload.provider !== provider) throw new Error('Expected bound request');
    return payload;
  };
  const reply = (data:object, previous = request()) => act(() => {
    window.onSessionSuppliers?.(JSON.stringify({ ...previous, sessionId:null, suppliers,
      bindingToken:'first-token', supplierId:'one', ...data }));
  });
  await waitFor(() => expect(lines().length).toBeGreaterThan(0));
  reply({});
  const trigger = view.container.querySelector('.button-area-left .codicon-settings');
  if (!trigger) throw new Error('Missing conversation menu');
  fireEvent.click(trigger);
  fireEvent.click(view.getByTestId('config-option-runtime-provider'));
  reply({});
  const options = () => within(view.getByRole('listbox'));
  expect(options().getByRole('option',{selected:true}).textContent).toContain('First');
  fireEvent.click(options().getByRole('option',{name:'Second'}));
  const pending = request();
  expect(pending).toMatchObject({provider,supplierId:'two',sessionId:null,bindingToken:'first-token'});
  expect(options().getByRole('option',{selected:true}).textContent).toContain('First');
  window.__ccguiBinding = 2;
  fireEvent(window, new Event('ccgui-binding'));
  reply({bindingToken:'new-chat'});
  reply({supplierId:'two'}, pending);
  expect(options().getByRole('option',{selected:true}).textContent).toContain('First');
  fireEvent.click(options().getByRole('option',{name:'Second'}));
  const retry = request();
  expect(retry).toMatchObject({supplierId:'two',bindingToken:'new-chat'});
  reply({error:'unavailable'});
  reply({supplierId:'two'}, retry);
  expect(options().getByRole('option',{selected:true}).textContent).toContain('First');
  expect(outgoing.mock.calls.some(([line]) => /^(switch_provider|switch_codex_provider|get_node_processes|set_thinking_enabled):/.test(line))).toBe(false);
});
