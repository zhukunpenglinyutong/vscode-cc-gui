import ReactDOM from 'react-dom/client';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { mountHost } from './stream.fixture.mjs';

it('waits for a fresh supplier reply before sending the first queued message after a global switch', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'page';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__INITIAL_TAB_MODEL__ = 'claude-sonnet-5[1m]';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  const root = vi.spyOn(ReactDOM, 'createRoot');
  const host = mountHost(window);
  const send = window.sendToJava;
  if (!send) throw new Error('Missing bridge');
  let delayed = '';
  const modelWrites: string[] = [];
  window.sendToJava = (payload: string) => {
    if (payload.startsWith('get_session_suppliers:')) {
      delayed = payload;
      return true;
    }
    if (payload.startsWith('set_model:')) modelWrites.push(payload);
    return send(payload);
  };
  try {
    await act(async () => { await import('../webview/src/main'); });
    await waitFor(() => expect(window.__dependencyStatusState).toBe('ready'));
    await waitFor(() => expect(delayed).toBeTruthy());
    const editor = document.querySelector<HTMLElement>('.input-editable');
    const submit = document.querySelector<HTMLButtonElement>('.submit-button');
    if (!editor || !submit) throw new Error('Missing chat composer');
    editor.textContent = 'first message';
    fireEvent.input(editor, { inputType: 'insertText' });
    await waitFor(() => expect(submit.disabled).toBe(false));
    await act(async () => { fireEvent.click(submit); });
    const turns = () => host.writes.filter(packet => packet.params.text);
    expect(turns()).toHaveLength(0);
    const original = delayed;
    await act(async () => {
      window.dispatchEvent(new MessageEvent('message', { data: {
        type: 'session-suppliers-refresh', detail: 'global-provider', epoch: 1,
      } }));
      send(original);
    });
    await waitFor(() => expect(delayed !== original).toBe(true));
    expect(turns()).toHaveLength(0);
    expect(modelWrites).toEqual([]);
    await act(async () => { send(delayed); });
    await waitFor(() => expect(turns()).toHaveLength(1));
    expect(modelWrites.at(-1)).toBe('set_model:claude-sonnet-5-5[1m]');
    expect(turns()[0].params.model).toBe('claude-sonnet-5-5[1m]');
  } finally {
    act(() => root.mock.results[0]?.value.unmount());
    root.mockRestore();
    host.dispose();
    delete window.__INITIAL_TAB_MODEL__;
  }
}, 20000);
