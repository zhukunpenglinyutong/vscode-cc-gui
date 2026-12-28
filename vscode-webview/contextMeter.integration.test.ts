import ReactDOM from 'react-dom/client';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { mountHost } from './stream.fixture.mjs';

it('renders the Claude prompt occupancy after a tool echoes the bare model and the result totals multiple calls', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'page';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__INITIAL_TAB_MODEL__ = 'claude-sonnet-5-5[1m]';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  const root = vi.spyOn(ReactDOM, 'createRoot');
  const host = mountHost(window);
  try {
    await act(async () => { await import('../webview/src/main'); });
    await waitFor(() => expect(window.__dependencyStatusState).toBe('ready'));
    const editor = document.querySelector<HTMLElement>('.input-editable');
    const submit = document.querySelector<HTMLButtonElement>('.submit-button');
    if (!editor || !submit) throw new Error('Missing chat composer');
    editor.textContent = 'check context';
    fireEvent.input(editor, { inputType: 'insertText' });
    await waitFor(() => expect(submit.disabled).toBe(false));
    await act(async () => { fireEvent.click(submit); });
    const turn = () => host.writes.find(row => row.params.text === 'check context');
    await waitFor(() => expect(turn()?.params.model).toBe('claude-sonnet-5-5[1m]'));
    const request = turn();
    if (!request) throw new Error('Missing turn');
    const { id } = request;
    const usage = { input_tokens: 2897, cache_read_input_tokens: 582528, cache_creation_input_tokens: 0 };
    await act(async () => {
      host.line(id, '[SESSION_ID] synthetic');
      host.line(id, '[MESSAGE] ' + JSON.stringify({ type: 'assistant', message: {
        model: 'claude-sonnet-5-5', usage, content: [{ type: 'tool_use', id: 'call', name: 'Read', input: {} }],
      } }));
      host.line(id, '[USAGE] ' + JSON.stringify(usage));
      host.line(id, '[MESSAGE] {"type":"result","usage":{"input_tokens":8000,"cache_read_input_tokens":920000}}');
      host.done(id);
    });
    await waitFor(() => expect(document.querySelector('.token-percentage-label')?.textContent).toBe('59%'));
    expect(document.querySelector('.token-tooltip')?.textContent).toContain('58.5% · 585.4k / 1M');
  } finally {
    act(() => root.mock.results[0]?.value.unmount());
    root.mockRestore();
    host.dispose();
    delete window.__INITIAL_TAB_MODEL__;
  }
}, 20000);
