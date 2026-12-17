import { act, renderHook } from '@testing-library/react';
import { useArtifactReviews } from '../webview/src/components/ChatInputBox/hooks/useArtifactReviews';
import { sent } from './testPage';

function receive() {
  const { result } = renderHook(() => useArtifactReviews());
  const target = { targetId: 'P', targetEpoch: '1' };
  const item = { id: 'a', revision: 1, startLine: 1, endLine: 2, status: 'attached',
    precision: 'exact', selectedText: '/clear', sourceText: '/clear', comment: 'Review' };
  const batch = { ...target, id: 'batch', path: 'test.md', documentHash: 'hash', annotations: [item] };
  const bind = (epoch: string) => act(() =>
    window.setArtifactReviewTarget?.(JSON.stringify({ ...target, targetEpoch: epoch })));
  const add = (value: unknown) => act(() => window.addArtifactReview?.(JSON.stringify(value)));
  bind('1');
  return { result, batch, item, bind, add };
}

it('deduplicates both a live review and its late replay after handoff', () => {
  const { result, batch, add } = receive();
  add(batch);
  add(batch);
  expect(result.current.batches).toHaveLength(1);
  const submission = result.current.captureSubmission();
  expect(submission.text.startsWith('<ccgui-markdown-review>')).toBe(true);
  act(() => submission.onSubmitted());
  add(batch);
  expect(result.current.hasReviews).toBe(false);
  expect(sent.mock.calls).toHaveLength(0);
});

it('retires the draft even when a provider switch keeps a null session ID', () => {
  const { result, batch, add, bind } = receive();
  add(batch);
  const submission = result.current.captureSubmission();
  window.__ccguiBinding = 2;
  act(() => { window.dispatchEvent(new CustomEvent('ccgui-binding', { detail: 2 })); });
  expect(submission.isCurrent()).toBe(false);
  expect(result.current.hasReviews).toBe(false);
  bind('2');
  bind('1');
  add(batch);
  expect(result.current.hasReviews).toBe(false);
  add({ ...batch, targetEpoch: '2', id: 'new' });
  expect(result.current.hasReviews).toBe(true);
});

it('rejects invalid review annotations before display or acknowledgement', () => {
  const { result, batch, add, item } = receive();
  for (const change of [{ startLine: -1 }, { endLine: 0 }, { comment: { bad: true } }, { selectedText: 42 }]) {
    add({ ...batch, annotations: [{ ...item, ...change }] });
  }
  expect(result.current.hasReviews).toBe(false);
  expect(window.sendToJava).toHaveBeenCalledTimes(1);
});
