import { renderHook } from '@testing-library/react';
import { sendBridgeEvent } from '../utils/bridge';
import { usePageStatus } from './usePageStatus';

afterEach(() => {
  delete window.__CCGUI_DRAFT_CACHE_KEY__;
  delete window.sendToJava;
});

it('syncs only changed status and title to an initialized typed panel', () => {
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'owned';
  const send = vi.fn();
  window.sendToJava = send;
  const { rerender } = renderHook(({ loading }) => usePageStatus('sid', loading, '标:题\n😀'), {
    initialProps: { loading: true },
  });
  rerender({ loading: true });
  rerender({ loading: false });
  expect(send.mock.calls.map(([payload]) => payload)).toEqual([
    'sync_loading_state:{"loading":true,"sessionId":"sid"}',
    'sync_completion_title:{"title":"标:题\\n😀","sessionId":"sid"}',
    'sync_loading_state:{"loading":false,"sessionId":"sid"}',
  ]);
});

it('honors refusal without retaining sensitive content or throwing', () => {
  window.sendToJava = vi.fn(() => false);
  expect(sendBridgeEvent('test', '冒号:\n😀')).toBe(false);
  expect(window.sendToJava).toHaveBeenCalledWith('test:冒号:\n😀');
  window.sendToJava = vi.fn(() => { throw new Error('unavailable'); });
  expect(sendBridgeEvent('test')).toBe(false);
});
