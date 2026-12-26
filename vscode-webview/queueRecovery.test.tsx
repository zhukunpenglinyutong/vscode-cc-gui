import { useMessageQueue } from '../webview/src/hooks/useMessageQueue';
import { act, renderHook, waitFor } from '@testing-library/react';
import './testPage';
import { recoverQueue } from './queueRecovery';
import { useQueueRecovery } from '../webview/src/hooks/useQueueRecovery';
import { queueRecoveryRequest } from '../webview/src/hooks/queueRecoveryBridge';

const scope = { provider: 'claude', sessionId: 'one', transitioning: false };
const row = { id: 'item', queuedAt: 1, content: '@a', draftContent: '@a' };

function respond(payload: object) {
  window.sendToJava = vi.fn((line: string) => {
    const { requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
    window.dispatchEvent(new CustomEvent('queue-recovery-response', { detail: { requestId, ...payload } }));
  });
}

it('hides the previous session backup when returning to an unbound chat', async () => {
  respond({ ok:true, owner:'active', candidates:[{ owner:'closed', revision:1, items:[row] }] });
  const page = renderHook((bound: boolean) => useQueueRecovery(bound ? scope : undefined), { initialProps:true });
  await waitFor(() => expect(page.result.current.candidates).toHaveLength(1));
  page.rerender(false);
  expect(page.result.current.candidates).toEqual([]);
  expect(page.result.current.status).toBe('unbound');
});

it('requires valid metadata for restored drafts and only accepts a well-formed receipt', async () => {
  const invalid = { ...row, draftFileSpans:[{ offset:-1, absolutePath:'/a', displayPath:'a' }] };
  window.__ccguiPageState?.setState({ ccguiChat:{ key:'P', generation:1, queue:[invalid] } });
  expect(recoverQueue()).toEqual([]);
  respond({ ok:true, items:[invalid] });
  await expect(queueRecoveryRequest({ ...scope, action:'restore' })).rejects.toThrow('QUEUE_RESTORE_UNCONFIRMED');
});

it('cleans up in-flight attachment requests when the page closes', async () => {
  window.sendToJava = vi.fn();
  const request = queueRecoveryRequest({ ...scope, action:'putAttachment' });
  window.dispatchEvent(new Event('pagehide'));
  await expect(request).rejects.toThrow('STALE_BINDING');
});

it('does not auto-send a recovered insertion when its late rejection arrives', () => {
  const pending = { ...row, status: 'steering', steerId: 'attempt', steerSession: 'one' };
  window.__ccguiPageState?.setState({ ccguiChat: { key: 'P', generation: 1, queue: [pending] } });
  const onExecute = vi.fn();
  const page = renderHook((isLoading: boolean) => useMessageQueue({ isLoading, onExecute }), { initialProps: true });
  expect(page.result.current.queue).toMatchObject([{ id: 'item', manual: true }]);
  act(() => page.result.current.markSteeredRejected('item', 'stale'));
  page.rerender(false);
  expect(page.result.current.queue).toMatchObject([{ id: 'item', manual: true, steerReason: 'stale' }]);
  expect(onExecute).toHaveBeenCalledTimes(0);
});
