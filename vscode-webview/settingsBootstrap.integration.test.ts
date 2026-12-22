import { mountStartupHost } from './stream.fixture.mjs';
import { startInitialSettingsRequest, cancelSettingsRequests } from '../webview/src/hooks/windowCallbacks/settingsBootstrap';
import { BRIDGE_READY_EVENT } from '../webview/src/utils/bridgeStartup';

afterEach(() => {
  cancelSettingsRequests();
  delete window.updateSendShortcut;
  delete window.sendToJava;
  delete window.__ccguiPageState;
  delete window.__ccguiRequestResult;
  delete window.__ccguiRequest;
  vi.useRealTimers();
});

it.each([false, true])('loads the saved shortcut when a binding reply is delayed (%s)', async delayed => {
  const host = await mountStartupHost(window);
  vi.useFakeTimers();
  const shortcut = vi.fn();
  window.updateSendShortcut = shortcut;
  try {
    await host.route();
    host.receive();
    window.sendToJava?.('frontend_ready:');
    await host.route();
    host.receive();
    startInitialSettingsRequest();
    vi.advanceTimersByTime(180);
    window.sendToJava?.('create_new_session:' + JSON.stringify({ provider: 'claude', transitionToken: 'switch' }));
    await host.route();
    expect(host.replies.some(msg => msg.type === 'binding_changed')).toBe(true);
    if (!delayed) host.receive();
    vi.advanceTimersByTime(50);
    await host.route();
    expect(host.replies.filter(msg => msg.code === 'stale_binding')).toHaveLength(delayed ? 4 : 0);
    host.receive();
    await vi.advanceTimersByTimeAsync(1000);
    await host.route();
    host.receive();
    expect(shortcut).toHaveBeenCalledWith('{"sendShortcut":"cmdEnter"}');
    expect(shortcut).toHaveBeenCalledTimes(1);
  } finally {
    host.dispose();
  }
});

it('retries only an unconfirmed read and ignores a retired request after remount', async () => {
  vi.useFakeTimers();
  let settle: (ok: boolean) => void = () => {};
  const pending = new Promise<boolean>(resolve => { settle = resolve; });
  const request = vi.fn<(payload: string) => Promise<boolean>>().mockResolvedValue(true)
    .mockReturnValueOnce(pending);
  window.__ccguiRequest = request;
  startInitialSettingsRequest();
  await vi.advanceTimersByTimeAsync(200);
  window.dispatchEvent(new Event(BRIDGE_READY_EVENT));
  expect(request).toHaveBeenCalledTimes(4);
  cancelSettingsRequests();
  request.mockResolvedValueOnce(false);
  startInitialSettingsRequest();
  settle(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(request).toHaveBeenCalledTimes(9);
  expect(request.mock.calls.at(-1)).toEqual(['get_streaming_enabled:']);
  expect(vi.getTimerCount()).toBe(0);
});

it('stops retrying a permanently rejected VS read and removes the ready listener', async () => {
  vi.useFakeTimers();
  const request = vi.fn(async (payload: string) => payload !== 'get_send_shortcut:');
  window.__ccguiRequest = request;
  startInitialSettingsRequest();
  await vi.advanceTimersByTimeAsync(20000);
  window.dispatchEvent(new Event(BRIDGE_READY_EVENT));
  expect(request.mock.calls.filter(([payload]) => payload === 'get_send_shortcut:')).toHaveLength(30);
  expect(request).toHaveBeenCalledTimes(33);
  expect(vi.getTimerCount()).toBe(0);
});
