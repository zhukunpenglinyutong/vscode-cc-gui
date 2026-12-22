import ReactDOM from 'react-dom/client';
import { act, fireEvent, waitFor } from '@testing-library/react';
import { mountHost } from './stream.fixture.mjs';
import { readPageState, savePageState } from './pageState';

function element(selector: string) {
  const node = document.querySelector<HTMLElement>(selector);
  if (!node) throw new Error('Missing ' + selector);
  return node;
}

it('carries only the editable draft through an accepted CLI switch on the real VS binding', async () => {
  document.body.innerHTML = '<div id="app"></div>';
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'draft-page';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  const root = vi.spyOn(ReactDOM, 'createRoot');
  const host = mountHost(window);
  try {
    await act(async () => { await import('../webview/src/main'); });
    await waitFor(() => expect(host.events).toContain('frontend_ready'));
    const input = element('.input-editable');
    input.textContent = 'keep this text';
    fireEvent.input(input, { inputType: 'insertText' });
    await act(async () => {
      window.insertFileReferencesAtCursor?.(['/workspace/folder/file.ts']);
      fireEvent.paste(input, { clipboardData: {
        items: [{ type: 'image/png', getAsFile: () => new File(['A'], 'a.png', { type: 'image/png' }) }],
      } });
    });
    const image = 'img[src="data:image/png;base64,QQ=="]';
    await waitFor(() => expect(document.querySelector(image)).toBeTruthy());
    await waitFor(() => expect(readPageState().draft).toContain('keep this text'));
    const before = readPageState();
    expect(input.textContent).toContain('file.ts');
    savePageState({ dialogDrafts: { stale: {} } });
    fireEvent.click(element('button.provider-compact'));
    await act(async () => { fireEvent.click(element('.provider-dropdown [data-provider-id="codex"]')); });
    await waitFor(() => expect(element('.button-area').dataset.provider).toBe('codex'));
    expect(window.__ccguiBinding).toBe(2);
    expect(element('.input-editable').textContent).toContain('keep this text');
    expect(element('.input-editable').textContent).toContain('file.ts');
    expect(document.querySelector(image)).toBeTruthy();
    expect(readPageState()).toMatchObject({ draft: before.draft, attachments: before.attachments });
    expect(readPageState().dialogDrafts).toBeUndefined();
    expect(host.writes.some(write => write.params.text)).toBe(false);
  } finally {
    await act(async () => { root.mock.results[0]?.value.unmount(); });
    root.mockRestore();
    host.dispose();
  }
}, 20000);
