import ReactDOM from 'react-dom/client';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { mountHost } from './stream.fixture.mjs';

function typeDraft(text: string) {
  const editor = document.querySelector<HTMLElement>('.input-editable');
  if (!editor) throw new Error('Missing chat composer');
  editor.textContent = text;
  fireEvent.input(editor, { inputType: 'insertText' });
  return editor;
}

async function submit(text: string) {
  typeDraft(text);
  const send = document.querySelector<HTMLButtonElement>('.submit-button');
  if (!send) throw new Error('Missing submit button');
  await waitFor(() => expect(send.disabled).toBe(false));
  await act(async () => { fireEvent.click(send); });
}

async function checkFastTerminal(host: ReturnType<typeof mountHost>) {
  await submit('synthetic-prompt');
  await waitFor(() => expect(host.writes[0]?.params.text).toBe('synthetic-prompt'));
  const id = host.writes[0].id;
  await act(async () => {
    host.line(id, '[SESSION_ID] synthetic');
    host.line(id, '[STREAM_START]');
    host.line(id, '[CONTENT_DELTA] "synthetic-answer"');
    host.line(id, '[MESSAGE] {"type":"result","result":"synthetic-answer"}');
    host.line(id, '[STREAM_END]');
    host.done(id);
  });
  await waitFor(() => expect(document.body.textContent?.match(/synthetic-answer/g)).toHaveLength(1));
  expect(document.body.textContent?.match(/synthetic-prompt/g)).toHaveLength(1);
  await waitFor(() => expect(document.querySelector('.stop-button')).toBeNull());
  expect(host.writes.filter(p => p.params.text)).toHaveLength(1);
}

async function checkToolReplay(host: ReturnType<typeof mountHost>) {
  await submit('tool-prompt');
  const turn = () => host.writes.find(packet => packet.params.text === 'tool-prompt');
  await waitFor(() => expect(turn()).toBeDefined());
  const request = turn();
  if (!request) throw new Error('Missing tool request');
  const line = (value: string) => host.line(request.id, value);
  const tool = { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'sample.md' } };
  const text = (text: string) => ({ type: 'text', text });
  const snapshot = (content: unknown[]) => line('[MESSAGE] ' + JSON.stringify({
    type: 'assistant', message: { id: 'msg', content },
  }));
  await act(async () => {
    line('[CONTENT_DELTA] "before-tool"');
    snapshot([text('before-tool'), tool]);
    line('[MESSAGE] {"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"ok"}]}}');
    line('[BLOCK_RESET]');
    line('[CONTENT_DELTA] "after-tool"');
    line('[BLOCK_RESET]');
    line('[CONTENT_DELTA] "complete-tail"');
  });
  await act(async () => {
    snapshot([text('before-tool'), tool, text('after-toolcomplete-tail')]);
    line('[MESSAGE] {"type":"result","result":"complete-tail"}');
    host.done(request.id);
  });
  await waitFor(() => expect(document.querySelector('.stop-button')).toBeNull());
  await waitFor(() => expect(document.body.textContent?.match(/before-tool|sample\.md|after-tool|complete-tail/g))
    .toEqual(['before-tool', 'sample.md', 'after-tool', 'complete-tail']));
}

async function checkSteer(host: ReturnType<typeof mountHost>) {
  await submit('next-prompt');
  await waitFor(() => expect(host.writes.some(p => p.params.text === 'next-prompt')).toBe(true));
  const next = host.writes.find(packet => packet.params.text === 'next-prompt');
  const probe = host.writes.at(-1);
  if (!next || probe?.method !== 'claude.getCapabilities') throw new Error('Missing next request or probe');
  await act(async () => {
    host.line(next.id, '[CONTENT_DELTA] "response-before"');
    host.reply(probe.id, { steer: true });
  });
  const editor = typeDraft('steer-prompt');
  await act(async () => {
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.keyUp(editor, { key: 'Enter', code: 'Enter', keyCode: 13 });
  });
  await waitFor(() => expect(document.querySelector('.message-queue-steer')).toBeTruthy());
  const insert = document.querySelector<HTMLButtonElement>('.message-queue-steer');
  if (!insert) throw new Error('No insertion action for a supported active turn');
  await act(async () => { fireEvent.click(insert); });
  const pending = host.writes.at(-1);
  if (pending?.method !== 'claude.steer') throw new Error('No injection');
  expect(pending.params.message).toBe('steer-prompt');
  const { sessionId, runtimeSessionEpoch, steerId } = pending.params;
  await act(async () => {
    host.reply(pending.id, { accepted: true, steerId, steerUuid: 'uuid' });
    host.receipt({ sessionId, runtimeSessionEpoch, steerId, steerUuid: 'uuid', status: 'folded' });
    host.line(next.id, '[CONTENT_DELTA] "response-after"');
    host.done(next.id);
  });
  await waitFor(() => expect(document.body.textContent).toMatch(/response-before.*steer-prompt.*response-after/s));
  expect(document.body.textContent?.match(/steer-prompt/g)).toHaveLength(1);
  expect(host.writes.filter(p => p.params.text)).toHaveLength(2);
}

it('renders fast terminals, steers and replayed tool snapshots once via the real page and host', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'page';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  const root = vi.spyOn(ReactDOM, 'createRoot');
  const host = mountHost(window);
  try {
    await act(async () => { await import('../webview/src/main'); });
    await waitFor(() => expect(host.events).toContain('frontend_ready'));
    await waitFor(() => expect(window.__dependencyStatusState).toBe('ready'));
    await checkFastTerminal(host);
    await checkSteer(host);
    await waitFor(() => expect(host.events).toContain('queue_recovery'));
    await waitFor(() => expect(document.querySelector('.stop-button')).toBeNull());
    await submit('/btw question outside the transcript');
    await waitFor(() => expect(host.writes.at(-1)?.method).toBe('claude.askSideQuestion'));
    const ask = host.writes.at(-1);
    if (!ask) throw new Error('Missing side question');
    expect(ask.params.question).toBe('question outside the transcript');
    expect(ask.params.sessionId).toBe('synthetic');
    await act(async () => { host.reply(ask.id, { response:'private answer' }); });
    await waitFor(() => expect(document.querySelector('.side-question-answer')?.textContent).toContain('private answer'));
    expect(host.writes.filter(p => p.params.text)).toHaveLength(2);
    await checkToolReplay(host);
  } finally {
    act(() => root.mock.results[0]?.value.unmount());
    root.mockRestore();
    host.dispose();
  }
}, 20000);
