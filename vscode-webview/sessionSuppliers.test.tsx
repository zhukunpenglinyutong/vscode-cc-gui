import { Providers } from './testPage';
import { act, render, fireEvent, waitFor, within } from '@testing-library/react';
import App from '../webview/src/App';
import { isRecord } from './pageState';

const suppliers = [{ id:'one', name:'First', available:true }, { id:'two', name:'Second', available:true }];

it('shows every local settings model in the Claude picker and permits selecting a non-default model', async () => {
  const outgoing = vi.fn<(line:string) => boolean>().mockReturnValue(true);
  window.sendToJava = outgoing;
  const view = render(<App />, { wrapper:Providers });
  await waitFor(() => expect(outgoing).toHaveBeenCalledWith(expect.stringMatching(/^get_session_suppliers:/)));
  const read = outgoing.mock.calls.map(([line]) => line).filter(line => line.startsWith('get_session_suppliers:')).at(-1);
  if (!read) throw new Error('Missing session supplier request');
  const request: unknown = JSON.parse(read.slice(read.indexOf(':') + 1));
  if (!isRecord(request)) throw new Error('Invalid session supplier request');
  const models = ['deepseek-v4-flash','doubao-seed-code','deepseek-v4-pro'].map(id =>
    ({ id, label:id, supports1MContext:true }));
  const local = '__local_settings_json__';
  act(() => window.onSessionSuppliers?.(JSON.stringify({ ...request, sessionId:null, supplierId:local,
    bindingToken:'local', suppliers:[{ id:local, name:local, available:true }],
    modelCatalog:{ models, defaultModel:'doubao-seed-code', replaceBuiltInOptions:true } })));
  const picker = view.getByTestId('model-config-trigger');
  fireEvent.click(picker);
  for (const model of models) expect(view.getByTestId('model-option-' + model.id)).toBeTruthy();
  expect(view.queryByTestId('model-option-claude-sonnet-5')).toBeNull();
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
