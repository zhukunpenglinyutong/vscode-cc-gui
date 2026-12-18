import ReactDOM from 'react-dom/client';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { mountHost } from './stream.fixture.mjs';
import { readPageState } from './pageState';
import { COMPOSITION_END_GUARD_MS } from '../webview/src/components/ChatInputBox/utils/enterKeyGuard';

type Host = ReturnType<typeof mountHost>;

function element(selector: string) {
  const el = document.querySelector<HTMLElement>(selector);
  if (!el) throw new Error('Missing chat element ' + selector);
  return el;
}

function resizeAndTheme(editor: HTMLElement) {
  // happy-dom has no layout engine. Supply measured widths to the real toolbar
  // and exercise both sides of its ResizeObserver/resize decision.
  const toolbar = element('.button-area');
  const left = element('.button-area-left');
  let width = 320;
  Object.defineProperty(toolbar, 'clientWidth', { get: () => width });
  Object.defineProperty(element('.button-area-right'), 'offsetWidth', { value: 80 });
  for (const child of left.children) Object.defineProperty(child, 'offsetWidth', { value: 96 });
  for (const [size, theme] of [[320, 'light'], [960, 'dark'], [320, 'dark']] as const) {
    width = size;
    act(() => {
      window.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'callback', name: 'onIdeThemeChanged', epoch: 1, args: [JSON.stringify({ isDark: theme === 'dark' })],
      } }));
    });
    expect(toolbar.classList.contains('button-area--compact')).toBe(size === 320);
    expect(toolbar.hasAttribute('data-measuring')).toBe(false);
    expect(document.documentElement.getAttribute('data-theme')).toBe(theme);
    expect(element('.input-editable')).toBe(editor);
    expect(editor.getAttribute('dir')).toBe('auto');
    expect(editor.textContent).toBe('继续');
  }
}

async function submitFirst(host: Host, editor: HTMLElement) {
  fireEvent.compositionStart(editor);
  editor.textContent = '继续';
  fireEvent.input(editor, { inputType: 'insertCompositionText', isComposing: true });
  fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
  fireEvent.compositionEnd(editor, { data:'继续' });
  fireEvent.keyUp(editor, { key: 'Enter', code: 'Enter' });
  resizeAndTheme(editor);
  await paste(editor, 'A');
  await waitFor(() => expect(element('.submit-button').hasAttribute('disabled')).toBe(false));
  expect(host.events.filter(event => event.startsWith('send_message'))).toHaveLength(0);
  await act(async () => { fireEvent.click(element('.submit-button')); });
  await waitFor(() => expect(host.writes[0]?.params.text).toBe('继续'));
  const { id, params } = host.writes[0];
  expect(params.attachments).toMatchObject([{ fileName: 'A.png', data:'QQ==' }]);
  await act(async () => {
    host.line(id, '[SESSION_ID] synthetic');
    host.line(id, '[STREAM_START]');
  });
  return id;
}

function startPaste(editor: HTMLElement, value: string) {
  const image = new File([value], value + '.png', { type: 'image/png' });
  fireEvent.paste(editor, { clipboardData: { files: [image] } });
}

async function paste(editor: HTMLElement, value: string) {
  startPaste(editor, value);
  await waitFor(() => expect(document.querySelector('img[src="data:image/png;base64,' + btoa(value) + '"]')).toBeTruthy());
}

async function enter(editor: HTMLElement) {
  await act(async () => {
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', keyCode: 13 });
    fireEvent.keyUp(editor, { key: 'Enter', code: 'Enter', keyCode: 13 });
  });
}

async function queueSecond(host: Host, editor: HTMLElement) {
  editor.textContent = '继续';
  fireEvent.input(editor, { inputType: 'insertText' });
  await paste(editor, 'B');
  await enter(editor);
  const row = await waitFor(() => element('.message-queue-item'));
  const id = row.dataset.dragSortId;
  if (!id) throw new Error('Missing queue identity');
  expect(readPageState().queue).toMatchObject([{ id, content: '继续', attachments: [{ fileName: 'B.png', data:'Qg==' }] }]);
  let reader: FileReader | undefined;
  const pending = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
    reader = this;
  });
  try {
    startPaste(editor, 'C');
    if (!reader) throw new Error('Missing pending image');
    fireEvent.click(element('.message-queue-edit'));
    expect(element('.message-queue-item')).toBe(row);
    expect(editor.textContent).toBe('');
    await act(async () => { reader?.dispatchEvent(new Event('error')); });
  } finally {
    pending.mockRestore();
  }
  fireEvent.click(element('.message-queue-edit'));
  expect(editor.textContent).toBe('继续');
  expect(document.querySelector('.message-queue-item')).toBeNull();
  await enter(editor);
  await waitFor(() => expect(element('.message-queue-item').dataset.dragSortId).toBe(id));
  expect(host.writes.filter(packet => packet.params.text)).toHaveLength(1);
  return id;
}

async function reorderImages(editor: HTMLElement, second: string) {
  editor.textContent = '稍后';
  fireEvent.input(editor, { inputType: 'insertText' });
  await paste(editor, 'D');
  await enter(editor);
  const queue = element('.message-queue');
  const rows = [...queue.querySelectorAll<HTMLElement>('.message-queue-item')];
  expect(rows).toHaveLength(2);
  const other = rows[0].dataset.dragSortId;
  if (!other || other === second) throw new Error('Expected distinct queue identities');
  const measures = [
    vi.spyOn(queue, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 320, 64)),
    ...rows.map((row, i) => vi.spyOn(row, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, i * 32, 320, 32))),
  ];
  try {
    // The queue displays in reverse order. Moving the upper row down should
    // make it next to send without exchanging the two rows' image payloads.
    fireEvent.pointerDown(element('.message-queue-drag-handle'), { button: 0, clientX: 10, clientY: 16 });
    fireEvent.pointerMove(window, { clientX: 10, clientY: 48 });
    fireEvent.pointerUp(window, { clientX: 10, clientY: 48 });
    expect(document.querySelector('[data-drag-sort-preview]')).toBeNull();
    expect(readPageState().queue).toMatchObject([
      { id: other, content: '稍后', attachments: [{ fileName: 'D.png', data:'RA==' }] },
      { id: second, content: '继续', attachments: [{ fileName: 'B.png', data:'Qg==' }] },
    ]);
    fireEvent.click(element('.message-queue-item:last-child .message-queue-remove'));
    expect(readPageState().queue).toMatchObject([{ id: second }]);
  } finally {
    measures.forEach(measure => measure.mockRestore());
  }
}

async function finish(host: Host, id: string, result: string) {
  await act(async () => {
    host.line(id, '[CONTENT_DELTA] ' + JSON.stringify(result));
    host.line(id, '[MESSAGE] ' + JSON.stringify({ type: 'result', result }));
    host.line(id, '[STREAM_END]');
    host.done(id);
  });
}

it('keeps IME and RTL intact in a narrow chat and carries only the queued draft image through editing', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'narrow';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  const root = vi.spyOn(ReactDOM, 'createRoot');
  const now = Date.now;
  const clock = vi.spyOn(Date, 'now');
  const host = mountHost(window);
  try {
    await act(async () => { await import('../webview/src/main'); });
    await waitFor(() => expect(window.__dependencyStatusState).toBe('ready'));
    const editor = element('.input-editable');
    const first = await submitFirst(host, editor);
    // The next explicit Enter is outside the IME confirmation interval.
    clock.mockImplementation(() => now() + COMPOSITION_END_GUARD_MS + 1);
    const queued = await queueSecond(host, editor);
    await reorderImages(editor, queued);
    await finish(host, first, 'سلام دنیا `npm`\n\n```ts\nconst value = 3;\n```');
    const messages = () => host.writes.filter(packet => packet.params.text);
    await waitFor(() => expect(messages()).toHaveLength(2));
    expect(messages()[1].params).toMatchObject({
      text: '继续', clientMessageId: queued, attachments: [{ fileName: 'B.png', data:'Qg==' }],
    });
    await finish(host, messages()[1].id, 'done');
    await waitFor(() => expect(document.querySelector('.md-block code.language-ts')).toBeTruthy());
    expect(element('.md-block code.language-ts').getAttribute('dir')).toBe('ltr');
    expect(element('.md-block code').getAttribute('dir')).toBe('ltr');
    expect(element('.md-block').getAttribute('dir')).toBe('auto');
    expect(document.body.textContent).toContain('سلام دنیا');
    expect(messages()).toHaveLength(2);
    expect(document.querySelector('.message-queue-item')).toBeNull();
  } finally {
    clock.mockRestore();
    act(() => root.mock.results[0]?.value.unmount());
    root.mockRestore();
    host.dispose();
  }
}, 20000);
