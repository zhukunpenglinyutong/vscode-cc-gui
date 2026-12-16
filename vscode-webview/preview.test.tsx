import { render, renderHook, act, cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import App from '../webview/src/App';
import { UIStateProvider, useUIState } from '../webview/src/contexts/UIStateContext';
import { SessionProvider } from '../webview/src/contexts/SessionContext';
import { MessagesProvider } from '../webview/src/contexts/MessagesContext';
import { TaskEventProvider } from '../webview/src/contexts/SubagentContext';
import { DialogProvider } from '../webview/src/contexts/DialogContext';
import { finishSessionTransition } from '../webview/src/utils/sessionTransitionState';
import { clearPendingStreamStart } from '../webview/src/utils/streamLifecycle';
import { readDialogDraft, writeDialogDraft } from '../webview/src/utils/dialogStateStorage';
import { readDraft, mirrorDraft } from '../webview/src/contexts/draftStorage';
import { useAttachmentPersistence } from '../webview/src/components/ChatInputBox/hooks/useAttachmentPersistence';

function Providers({ children }: { children: ReactNode }) {
  return <UIStateProvider><SessionProvider><MessagesProvider><TaskEventProvider><DialogProvider>
    {children}
  </DialogProvider></TaskEventProvider></MessagesProvider></SessionProvider></UIStateProvider>;
}

const attachment = { id: 'a', fileName: 'a.png', mediaType: 'image/png', data: 'aGk=' };
const sent = vi.fn<(line: string) => Promise<boolean>>();
let state: unknown;
beforeEach(() => {
  state = { keep: true };
  localStorage.clear();
  sessionStorage.clear();
  finishSessionTransition();
  clearPendingStreamStart();
  window.__sessionTransitioning = false;
  window.__sessionTransitionToken = undefined;
  window.__ccguiPageState = {
    getState: () => state, setState: (next: unknown) => { state = structuredClone(next); },
  };
  window.__ccguiRequest = sent.mockReset().mockResolvedValue(true);
  window.__ccguiBinding = 1;
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'P';
  window.__INITIAL_TAB_PROVIDER__ = 'claude';
  window.__CCGUI_PAGE_CONTEXT_READY__ = true;
  window.sendToJava = vi.fn();
});

afterEach(() => {
  cleanup();
  delete window.__ccguiPageState;
  delete window.__ccguiRequest;
  delete window.__ccguiBinding;
  delete window.__CCGUI_DRAFT_CACHE_KEY__;
  delete window.sendToJava;
});

it('closes unadapted writes and channel pickers at their actual controls', async () => {
  localStorage.setItem('model-selection-state', JSON.stringify({ currentProvider: 'codex' }));
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  expect(view.container.querySelector('.submit-button')).toBeTruthy();
  expect(view.container.querySelector('.codicon-settings-gear,.codicon-settings,.enhance-prompt-button')).toBeNull();
  expect(view.container.querySelector('.sdk-install-btn')).toBeNull();
  expect(view.container.querySelector('.button-area')?.getAttribute('data-provider')).toBe('claude');
});

it('persists text, attachments and pending answers only for the owning panel and deadline', async () => {
  const deadlineMs = Date.now() + 100000;
  mirrorDraft('draft P');
  writeDialogDraft('askUserQuestion', 'question', { dialogToken: 'x', deadlineMs, answers: { color: ['blue'] } });
  const restore = vi.fn();
  const save = renderHook(() => useAttachmentPersistence({ attachments: [attachment], isControlled: false, onRestore: restore }));
  save.unmount();
  sessionStorage.clear();
  expect(await readDraft()).toBe('draft P');
  expect(readDialogDraft('askUserQuestion', 'question', deadlineMs, 'x')).toMatchObject({ answers: { color: ['blue'] } });
  expect(readDialogDraft('askUserQuestion', 'question', deadlineMs + 1, 'x')).toBeNull();
  renderHook(() => useAttachmentPersistence({ attachments: [], isControlled: false, onRestore: restore })).unmount();
  expect(restore).toHaveBeenCalledWith([attachment]);
  window.__CCGUI_DRAFT_CACHE_KEY__ = 'Q';
  expect(await readDraft()).toBe('');
  expect(readDialogDraft('askUserQuestion', 'question', deadlineMs, 'x')).toBeNull();
  expect(state).toMatchObject({ keep: true });
});

it('protects page identity when a second binding replaces this session', async () => {
  mirrorDraft('original');
  window.__ccguiBinding = 2;
  expect(await readDraft()).toBe('');
  const page = renderHook(() => useUIState(), { wrapper: Providers });
  await act(async () => {});
  await act(async () => page.result.current.setCurrentView('settings'));
  expect(page.result.current.currentView).toBe('chat');
  act(() => page.result.current.setCurrentView('history'));
  expect(page.result.current.currentView).toBe('history');
});
