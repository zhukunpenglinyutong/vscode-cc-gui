import { setSessionClaudeModelMapping } from '../webview/src/utils/claudeModelMapping';
import { cleanup } from '@testing-library/react';
import type { ReactNode } from 'react';
import { UIStateProvider } from '../webview/src/contexts/UIStateContext';
import { SessionProvider } from '../webview/src/contexts/SessionContext';
import { MessagesProvider } from '../webview/src/contexts/MessagesContext';
import { TaskEventProvider } from '../webview/src/contexts/SubagentContext';
import { DialogProvider } from '../webview/src/contexts/DialogContext';
import { finishSessionTransition } from '../webview/src/utils/sessionTransitionState';
import { clearPendingStreamStart } from '../webview/src/utils/streamLifecycle';

export function Providers({ children }: { children: ReactNode }) {
  return <UIStateProvider><SessionProvider><MessagesProvider><TaskEventProvider><DialogProvider>
    {children}
  </DialogProvider></TaskEventProvider></MessagesProvider></SessionProvider></UIStateProvider>;
}

export const attachment = { id: 'a', fileName: 'a.png', mediaType: 'image/png', data: 'aGk=' };
export const sent = vi.fn<(line: string) => Promise<boolean>>();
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
  // Hook-only mounts have no ChatScreen supplier menu or host cache.
  setSessionClaudeModelMapping({});
  window.sendToJava = vi.fn((line: string) => {
    if (!line.startsWith('queue_recovery:')) return;
    const { requestId } = JSON.parse(line.slice(line.indexOf(':') + 1));
    window.dispatchEvent(new CustomEvent('queue-recovery-response', { detail: { requestId, ok:true, owner:'test-page', candidates:[] } }));
  });
});

afterEach(() => {
  cleanup();
  delete window.__ccguiPageState;
  delete window.__ccguiRequest;
  delete window.__ccguiBinding;
  delete window.__CCGUI_DRAFT_CACHE_KEY__;
  delete window.sendToJava;
});
