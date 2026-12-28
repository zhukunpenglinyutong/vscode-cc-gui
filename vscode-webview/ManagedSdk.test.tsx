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
      busy:false, source:'builtin', versions:['0.3.311','0.3.182'], ...fields,
    } })); });
  }
  function versions(version: string | null, latestVersion = '0.3.311') {
    expect(last()).toMatchObject({ action:'versions', revision:'r1' });
    reply({ requestId:last().requestId, version, revision:'checked', source:'remote', latestVersion,
      versions:[...new Set([latestVersion, '0.3.311', '0.3.182'])] });
  }
  return { view, last, reply, versions, calls };
}

it('G8 SDK renders only matching status and releases an outstanding request on unmount', async () => {
  const { view, last, reply, versions } = setup();
  expect(last().action).toBe('read');
  reply({ requestId:last().requestId });
  versions(null);
  fireEvent.click(view.getByRole('button', {name:/install.*0.3.311/i}));
  const request = last();
  expect(request).toMatchObject({ action:'install', version:'0.3.311', revision:'checked' });
  reply({ requestId:'not-this-page', version:'0.3.311' });
  expect(view.queryByRole('button',{name:/uninstall/i})).toBeNull();
  reply({ requestId:request.requestId, version:'0.3.311', revision:'r2' });
  fireEvent.click(view.getByRole('button', { name:'More actions' }));
  fireEvent.click(await view.findByRole('menuitem', { name:'Uninstall' }));
  expect(last().action).toBe('install');
  fireEvent.click(view.getByRole('button', { name:'Uninstall' }));
  const removal = last();
  expect(removal).toMatchObject({ action:'remove', revision:'r2' });
  view.unmount();
  expect(last()).toMatchObject({ action:'cancel', target:removal.requestId });
});

it('G8 SDK shows offline status and disables writes', () => {
  const { view, last, reply } = setup();
  reply({ requestId:last().requestId, offline:true, version:'0.3.182' });
  expect(last().action).toBe('read');
  expect(view.queryByText(/Latest stable/i)).toBeNull();
  expect(view.getByRole('button',{name:'More actions'}).hasAttribute('disabled')).toBe(true);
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
  expect(view.getByRole('button', {name:'Target v0.3.182'})).toBeTruthy();
  expect(view.getByRole('button', {name:'More actions'})).toBeTruthy();
});

it('discards the old revision if a refresh cannot reach the host', () => {
  const { view, last, reply, versions } = setup();
  reply({requestId:last().requestId, version:'0.3.311'});
  versions('0.3.311');
  window.sendToJava = () => false;
  fireEvent.click(view.getByRole('button', {name:'Refresh'}));
  expect(view.queryByRole('button', {name:/uninstall/i})).toBeNull();
  expect(view.getByRole('alert')).toBeTruthy();
});

it('shows the local SDK immediately, then offers the verified latest release as the default update', async () => {
  const { view, last, reply, versions } = setup();
  expect(last().action).toBe('read');
  reply({ requestId:last().requestId, version:'0.3.311' });
  expect(view.getByTitle('Installed v0.3.311')).toBeTruthy();
  expect(view.getByRole('button', {name:'Target v0.3.311'}).hasAttribute('disabled')).toBe(true);
  versions('0.3.311', '0.3.351');
  expect(view.getByTitle('Latest stable v0.3.351')).toBeTruthy();
  expect(last().action).toBe('versions');
  fireEvent.click(view.getByRole('button', {name:/update.*0.3.351/i}));
  expect(last()).toMatchObject({ action:'install', version:'0.3.351', revision:'checked' });
  expect(view.getByTitle('Installed v0.3.311')).toBeTruthy();
  reply({requestId:last().requestId, version:'0.3.351', revision:'installed', source:'remote',
    versions:['0.3.351','0.3.311'], latestVersion:'0.3.351'});
  expect(view.queryByText('Update available')).toBeNull();
  expect(view.getByTitle('Installed v0.3.351')).toBeTruthy();
  fireEvent.click(view.getByRole('button', {name:'Target v0.3.351'}));
  fireEvent.click(await view.findByText('v0.3.311'));
  fireEvent.click(view.getByRole('button', {name:/rollback.*0.3.311/i}));
  expect(last().version).toBe('0.3.351');
  expect(view.getByRole('dialog').textContent).toMatch(/rollback operation/i);
});

it('keeps an unlisted local version selected on fallback and ignores a late result after retry', () => {
  const { view, last, reply, versions } = setup();
  reply({requestId:last().requestId, version:'0.3.400'});
  const check = last();
  reply({requestId:check.requestId, version:'0.3.400', source:'fallback', error:'NPM_QUERY_TIMEOUT'});
  expect(view.getByText(/built-in recommended versions/i)).toBeTruthy();
  expect(view.getByText(/npm version query timed out/i)).toBeTruthy();
  expect(view.queryByText(/Latest stable/i)).toBeNull();
  expect(view.getByRole('button', {name:'Target v0.3.400'})).toBeTruthy();
  fireEvent.click(view.getByRole('button', {name:/retry/i}));
  expect(last().action).toBe('read');
  reply({requestId:last().requestId, version:'0.3.400'});
  reply({requestId:check.requestId, status:'failed'});
  versions('0.3.400', '0.3.351');
  expect(view.queryByText(/built-in recommended versions/i)).toBeNull();
  expect(view.queryByText('Update available')).toBeNull();
  expect(view.getByRole('button', {name:'Target v0.3.400'})).toBeTruthy();
});

it('defaults a new install to latest and cancels a slow download before reading back the local state', () => {
  vi.useFakeTimers();
  try {
    const { view, last, reply, versions, calls } = setup();
    reply({requestId:last().requestId});
    versions(null, '0.3.351');
    fireEvent.click(view.getByRole('button', {name:/install.*0.3.351/i}));
    const install = last();
    act(() => vi.advanceTimersByTime(200_000));
    expect(last()).toEqual(install);
    fireEvent.click(view.getByRole('button', {name:'Cancel'}));
    expect(calls.mock.calls.at(-2)?.[0]).toContain('"target":"' + install.requestId + '"');
    expect(last().action).toBe('read');
    reply({requestId:install.requestId, version:'0.3.351'});
    expect(view.queryByTitle('Installed v0.3.351')).toBeNull();
    reply({requestId:last().requestId});
    versions(null, '0.3.351');
    expect(view.queryByRole('button', {name:/uninstall/i})).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

it('rejects a latest tag outside the returned list and discards its revision', () => {
  const { view, last, reply } = setup();
  reply({requestId:last().requestId, version:'0.3.311'});
  reply({requestId:last().requestId, version:'0.3.311', source:'remote', latestVersion:'0.3.351'});
  expect(view.getByRole('alert')).toBeTruthy();
  expect(view.queryByText('Update available')).toBeNull();
  expect(view.queryByRole('button', {name:/uninstall/i})).toBeNull();
});

it('explains a missing native runtime without reporting the requested version as installed', () => {
  const { view, last, reply, versions } = setup();
  reply({requestId:last().requestId, version:'0.3.311'});
  versions('0.3.311', '0.3.351');
  fireEvent.click(view.getByRole('button', {name:/update.*0.3.351/i}));
  reply({requestId:last().requestId, status:'runtime'});
  expect(view.getByRole('alert').textContent).toMatch(/Claude executable.*unchanged/i);
  expect(view.queryByTitle('Installed v0.3.351')).toBeNull();
  fireEvent.click(view.getByRole('button', {name:'Refresh'}));
  expect(last().action).toBe('read');
});

it.each([
  ['tool', /Node\.js.*npm.*unchanged.*ccGui\.nodePath/i],
  ['toolChanged', /changed.*unchanged.*refresh/i],
  ['npmStart', /start npm.*unchanged/i],
  ['npmTimeout', /npm download timed out.*unchanged/i],
  ['npm', /npm.*download.*unchanged/i],
  ['package', /verification.*unchanged/i],
  ['replace', /replacement failed.*unchanged/i],
])('reports the failed SDK stage %s without signaling success or showing backend text', (status, pattern) => {
  const { view, last, reply, versions } = setup();
  reply({requestId:last().requestId, version:'0.3.311'});
  versions('0.3.311', '0.3.351');
  fireEvent.click(view.getByRole('button', {name:/update.*0.3.351/i}));
  reply({ requestId:last().requestId, status, error:'private-npm-message' });
  expect(view.getByRole('alert').textContent).toMatch(pattern);
  expect(/private-npm-message|reload the window|backup-/i.test(view.container.textContent)).toBe(false);
  expect(view.queryByTitle('Installed v0.3.351')).toBeNull();
});
