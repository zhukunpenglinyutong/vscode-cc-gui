import { act, fireEvent, render } from '@testing-library/react';
import '../webview/src/i18n/config';
import './testPage';
import { isRecord } from './pageState';
import ManagedSdk from './ManagedSdk';

function setup() {
  const calls = vi.fn<(payload:string)=>boolean>().mockReturnValue(true);
  window.sendToJava = calls;
  const view = render(<ManagedSdk />);
  function last() {
    const payload = calls.mock.calls.at(-1)?.[0];
    if (!payload?.startsWith('managed_sdk:')) throw new Error('No SDK request');
    const data: unknown = JSON.parse(payload.slice(payload.indexOf(':') + 1));
    if (!isRecord(data)) throw new Error('Bad request');
    return data;
  }
  function reply(fields:Record<string, unknown>) {
    act(() => { window.dispatchEvent(new MessageEvent('message', { data: {
      type:'managed_sdk_result', status:'success', revision:'r1', version:null, offline:false,
      busy:false, versions:['0.3.311','0.3.182'], ...fields,
    } })); });
  }
  return { view, last, reply };
}

it('G8 SDK renders only matching status and releases an outstanding request on unmount', () => {
  const { view, last, reply } = setup();
  expect(last().action).toBe('read');
  reply({ requestId:last().requestId });
  fireEvent.click(view.getByRole('button', {name:/install.*0.3.311/i}));
  const request = last();
  expect(request).toMatchObject({ action:'install', version:'0.3.311', revision:'r1' });
  reply({ requestId:'not-this-page', version:'0.3.311' });
  expect(view.queryByRole('button',{name:/uninstall/i})).toBeNull();
  reply({ requestId:request.requestId, version:'0.3.311', revision:'r2' });
  fireEvent.click(view.getByRole('button',{name:/uninstall/i}));
  const removal = last();
  expect(removal).toMatchObject({ action:'remove', revision:'r2' });
  view.unmount();
  expect(last()).toMatchObject({ action:'cancel', target:removal.requestId });
});

it('G8 SDK shows offline status and disables writes', () => {
  const { view, last, reply } = setup();
  reply({ requestId:last().requestId, offline:true, version:'0.3.182' });
  expect(view.getByRole('button',{name:/uninstall/i}).hasAttribute('disabled')).toBe(true);
  expect(view.getByText(/offline/i)).toBeTruthy();
});

it('keeps Claude Code SDK visible without write actions on verification failure and recovers on refresh', () => {
  const { view, last, reply } = setup();
  const first = last();
  reply({ requestId:first.requestId, status:'unsafe' });
  expect(view.getByText('Claude Code SDK')).toBeTruthy();
  expect(view.getByRole('alert').textContent).toMatch(/symbolic links/i);
  expect(view.queryByRole('button', {name:/install/i})).toBeNull();
  fireEvent.click(view.getByRole('button', {name:/refresh/i}));
  const retry = last();
  expect(retry.action).toBe('read');
  reply({ requestId:first.requestId, version:'0.3.182' });
  expect(view.queryByText('v0.3.182')).toBeNull();
  reply({ requestId:retry.requestId, version:'0.3.182' });
  expect(view.queryByRole('alert')).toBeNull();
  expect(view.getByText('v0.3.182')).toBeTruthy();
  expect(view.getByRole('button', {name:/uninstall/i})).toBeTruthy();
});

it('discards the old revision if a refresh cannot reach the host', () => {
  const { view, last, reply } = setup();
  reply({requestId:last().requestId, version:'0.3.311'});
  window.sendToJava = () => false;
  fireEvent.click(view.getByRole('button', {name:'Refresh'}));
  expect(view.queryByRole('button', {name:/uninstall/i})).toBeNull();
  expect(view.getByRole('alert')).toBeTruthy();
});
