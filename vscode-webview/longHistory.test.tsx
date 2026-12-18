import ReactDOM from 'react-dom/client';
import { act, fireEvent, waitFor } from '@testing-library/react';
import type { ClaudeContentBlock, ClaudeMessage } from '../webview/src/types';
import { mountHost } from './stream.fixture.mjs';

type Host = ReturnType<typeof mountHost>;

function history() {
  const rows: ClaudeMessage[] = [];
  for (let n = 1; n <= 72; n++) {
    const text = n === 42 || n === 43 ? '继续' : 'Question-' + n;
    const content: ClaudeContentBlock[] = [{ type: 'text', text }];
    if (text === '继续') content.push({ type: 'image', src: 'data:image/png;base64,' + (n === 42 ? 'QQ==' : 'Qg==') });
    rows.push({ type: 'user', content: text, raw: { uuid: 'user-' + n, message: { content } } });
    const answer = 'Answer-' + n;
    rows.push({ type: 'assistant', content: answer, raw: {
      uuid: 'assistant-' + n, message: { content: [{ type: 'text', text: answer }] },
      // Plain transport metadata makes the first prepend span multiple chunks.
      ...(n === 23 ? { metadata: 'x'.repeat(90000) } : {}),
    } });
  }
  return { sessionId: 'long', title: 'Long discussion', rows };
}

function element(selector: string) {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error('Missing ' + selector);
  return el;
}

const control = '.collapsed-messages-indicator';
const trigger = '.turn-directory-trigger';
const chat = () => element('.messages-container').textContent ?? '';
const count = (host: Host, name: string) => host.events.filter(event => event === name).length;
const click = async (selector: string) => act(async () => { fireEvent.click(element(selector)); });

async function assertPage(host: Host, fromTurn: number, pages: number) {
  await waitFor(() => expect(window.__claudeHistoryPageInfo?.fromTurn).toBe(fromTurn));
  await waitFor(() => expect(host.presentation).toBe('rendered'));
  expect(count(host, 'history_dom_committed')).toBe(pages);
  expect(count(host, 'history_render_complete')).toBe(pages);
}

async function openHistory(host: Host) {
  await click('button .codicon-history');
  await waitFor(() => expect(element('.history-item').textContent).toContain('Long discussion'));
  await click('.history-item');
  await assertPage(host, 42, 1);
  expect(count(host, 'load_session')).toBe(1);
  expect(window.__claudeHistoryPageInfo).toMatchObject({ totalTurns: 72, loadedMessageCount: 60 });
  expect(document.querySelectorAll('.message.user')).toHaveLength(5);
  expect(chat()).toContain('Answer-72');
  expect(chat().includes('Answer-42')).toBe(false);
}

async function startLive(host: Host) {
  const editor = element('.input-editable');
  editor.textContent = 'Live-question';
  fireEvent.input(editor, { inputType: 'insertText' });
  await waitFor(() => expect(element('.submit-button').hasAttribute('disabled')).toBe(false));
  await click('.submit-button');
  await waitFor(() => expect(host.writes.some(p => p.params.text === 'Live-question')).toBe(true));
  const request = host.writes.find(p => p.params.text === 'Live-question');
  if (!request) throw new Error('Missing live request');
  await act(async () => {
    host.line(request.id, '[STREAM_START]');
    host.line(request.id, '[CONTENT_DELTA] "live-before"');
  });
  await waitFor(() => expect(chat()).toContain('live-before'));
  return request.id;
}

async function seek(host: Host, id: string) {
  expect(count(host, 'load_turn_directory')).toBe(0);
  await click(trigger);
  await waitFor(() => expect(element(trigger).textContent).toContain('/ 73'));
  fireEvent.change(element('.turn-directory-panel input'), { target: { value: 'Question-17' } });
  await waitFor(() => expect(document.querySelectorAll('.turn-directory-item')).toHaveLength(1));
  await click('.turn-directory-item');
  await waitFor(() => expect(element('.directory-history-turn').textContent).toContain('Answer-17'));
  expect(count(host, 'load_history_turn')).toBe(1);
  await act(async () => { host.line(id, '[CONTENT_DELTA] " live-during"'); });
  await waitFor(() => expect(chat()).toContain('live-before live-during'));
  expect(element('.directory-history-turn').textContent).toContain('Question-17');
  await click('.directory-history-turn > button');
  expect(document.querySelector('.directory-history-turn')).toBeNull();
  expect(chat()).toContain('live-before live-during');
  await assertPage(host, 42, 1);
}

// happy-dom has no layout. Give each rendered message a stable measured
// height and derive its position from the actual order and container scroll.
function measureViewport() {
  const container = element('.messages-container');
  const anchor = element(control).nextElementSibling;
  if (!anchor) throw new Error('Missing first visible message');
  const messages = () => Array.from(container.querySelectorAll('.message'));
  expect(messages().indexOf(anchor)).toBe(0);
  Object.defineProperties(container, {
    clientHeight: { value: 360, configurable: true },
    scrollHeight: { get: () => messages().length * 40, configurable: true },
  });
  const position = () => messages().indexOf(anchor) * 40 - container.scrollTop;
  anchor.getBoundingClientRect = () => new DOMRect(0, position(), 320, 40);
  container.scrollTop = 20;
  fireEvent.wheel(container, { deltaY: -100 });
  fireEvent.scroll(container);
  return position;
}

async function delayedPage(host: Host, id: string) {
  host.holdParts();
  for (let tries = 0; tries < 8 && !host.heldParts; tries++) await click(control);
  expect(host.heldParts).toBeGreaterThan(1);
  expect(count(host, 'load_claude_history_page')).toBe(1);
  expect(host.presentation).toBeUndefined();
  expect(chat().includes('Answer-42')).toBe(false);
  await act(async () => { host.line(id, '[CONTENT_DELTA] " live-pending"'); });
  await waitFor(() => expect(chat()).toContain('live-during live-pending'));
  await act(async () => { host.deliverParts({ dropFirst: true }); });
  expect(window.__claudeHistoryPageInfo?.fromTurn).toBe(42);
  expect(count(host, 'history_dom_committed')).toBe(1);
  expect(count(host, 'history_render_complete')).toBe(1);
  expect(host.presentation).toBeUndefined();
  expect(chat().includes('Answer-42')).toBe(false);
  expect(chat()).toContain('live-during live-pending');
  host.holdParts();
  await click(control);
  expect(count(host, 'load_claude_history_page')).toBe(2);
  expect(host.heldParts).toBeGreaterThan(1);
  const position = measureViewport();
  const top = position();
  await act(async () => { host.deliverParts(); });
  await assertPage(host, 12, 2);
  expect(position()).toBe(top);
  expect(element('.messages-container').scrollTop).toBeGreaterThan(20);
  expect(chat()).toContain('Answer-42');
  expect(chat()).toContain('Answer-43');
  const images = [...document.querySelectorAll('.user-message-images img')].map(node => node.getAttribute('src'));
  expect(images).toEqual(['data:image/png;base64,QQ==', 'data:image/png;base64,Qg==']);
}

async function finish(host: Host, id: string) {
  await act(async () => {
    host.line(id, '[CONTENT_DELTA] " live-after"');
    host.line(id, '[STREAM_END]');
    host.done(id);
  });
  await waitFor(() => expect(chat()).toContain('live-before live-during live-pending live-after'));
  await click(control);
  await assertPage(host, 0, 3);
  expect(document.querySelector(control)).toBeNull();
  expect(document.querySelectorAll('.message.user')).toHaveLength(73);
  expect(chat().match(/继续/g)).toHaveLength(2);
  const answers = [...document.querySelectorAll('.message.assistant')].flatMap(row => row.textContent?.match(/Answer-\d+/g) ?? []);
  expect(answers).toEqual(Array.from({ length: 72 }, (_, n) => 'Answer-' + (n + 1)));
  expect(chat().match(/live-before live-during live-pending live-after/g)).toHaveLength(1);
  expect(host.writes.filter(p => p.params.text)).toHaveLength(1);
}

it('keeps live deltas during a directory jump, delayed multipart prepend and final page through the real page bootstrap', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'long-page';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  const root = vi.spyOn(ReactDOM, 'createRoot');
  const host = mountHost(window, history());
  try {
    await act(async () => { await import('../webview/src/main'); });
    await waitFor(() => expect(host.events).toContain('frontend_ready'));
    await waitFor(() => expect(window.__dependencyStatusState).toBe('ready'));
    await openHistory(host);
    const id = await startLive(host);
    await seek(host, id);
    await delayedPage(host, id);
    await finish(host, id);
  } finally {
    act(() => root.mock.results[0]?.value.unmount());
    root.mockRestore();
    host.dispose();
  }
}, 20000);
