import { act, renderHook } from '@testing-library/react';
import { createInstance } from 'i18next';
import { useState, type ReactNode } from 'react';
import { MessagesProvider, useMessages } from './MessagesContext';
import { SessionProvider, useSession } from './SessionContext';
import { UIStateProvider, useUIState } from './UIStateContext';
import { useMessageQueue } from '../hooks/useMessageQueue';
import { useModelProviderState } from '../hooks/useModelProviderState';
import { useAttachmentPersistence } from '../components/ChatInputBox/hooks/useAttachmentPersistence';
import type { Attachment } from '../components/ChatInputBox/types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const t = await createInstance().init({ lng: 'en', resources: {} });

function wrapper({ children }: { children: ReactNode }) {
  return <UIStateProvider><SessionProvider><MessagesProvider>{children}</MessagesProvider></SessionProvider></UIStateProvider>;
}

function page(key: string) {
  window.__CCGUI_DRAFT_CACHE_KEY__ = key;
  const execute = vi.fn();
  const hook = renderHook(() => {
    const session = useSession();
    const chat = useMessages();
    const ui = useUIState();
    const [attachments, setAttachments] = useState<Attachment[]>([]);
    useAttachmentPersistence({ attachments, onRestore: setAttachments, isControlled: false });
    const queue = useMessageQueue({ isLoading: chat.loading, onExecute: execute });
    const model = useModelProviderState({ t, addToast: vi.fn() });
    return { session, chat, ui, queue, model, attachments, setAttachments };
  }, { wrapper, reactStrictMode: true });
  return { ...hook, execute };
}

const file = { id: 'one', fileName: 'one.png', mediaType: 'image/png', data: 'aGk=' };
let state: unknown;

beforeEach(() => {
  state = { unrelated: 23 };
  localStorage.clear();
  window.sendToJava = vi.fn();
  window.__ccguiPageState = {
    getState: () => state,
    setState: (next: unknown) => { state = structuredClone(next); },
  };
});

afterEach(() => {
  delete window.__CCGUI_DRAFT_CACHE_KEY__;
  delete window.__ccguiPageState;
  delete window.sendToJava;
});

it('restores the owning chat, attachments, model and queue without sending on reload', () => {
  const first = page('P');
  act(() => {
    const { session, chat, model, ui, setAttachments, queue } = first.result.current;
    session.setCurrentSessionId('same');
    session.setCustomSessionTitle('title P');
    model.handleProviderSelect('codex');
    ui.setDraftInput('draft P');
    setAttachments([file]);
    chat.setMessages([{ type: 'user', content: 'same' }, { type: 'assistant', content: 'partial', isStreaming: true }]);
    chat.setLoading(true);
    queue.enqueue('follow up', [file]);
  });
  first.unmount();
  expect(state).toMatchObject({ unrelated: 23 });
  const reload = page('P');
  const { session, chat, model, ui, queue, attachments } = reload.result.current;
  expect(model.currentProvider).toBe('codex');
  expect(session.currentSessionId).toBe('same');
  expect(session.customSessionTitle).toBe('title P');
  expect(ui.draftInput).toBe('draft P');
  expect(attachments).toEqual([file]);
  expect(chat.messages).toEqual([{ type: 'user', content: 'same' }]);
  expect(chat.loading).toBe(true);
  expect(queue.queue).toMatchObject([{ content: 'follow up', attachments: [file] }]);
  expect(reload.execute).not.toHaveBeenCalled();
  act(() => reload.result.current.chat.setLoading(false));
  expect(reload.execute).toHaveBeenCalledTimes(1);
  reload.unmount();
  const again = page('P');
  expect(again.result.current.queue.queue).toEqual([]);
  expect(again.execute).not.toHaveBeenCalled();
});

it('rejects an old panel cache, including after host restart with an identical native session ID', () => {
  const first = page('P');
  act(() => {
    const { model, ui, setAttachments, queue, chat, session } = first.result.current;
    session.setCurrentSessionId('same');
    model.handleProviderSelect('codex');
    ui.setDraftInput('draft P');
    setAttachments([file]);
    chat.setLoading(true);
    queue.enqueue('private', [file]);
  });
  first.unmount();
  const next = page('Q');
  act(() => next.result.current.session.setCurrentSessionId('same'));
  const { chat, model, ui, queue, attachments } = next.result.current;
  expect(model.currentProvider).toBe('claude');
  expect(ui.draftInput).toBe('');
  expect(attachments).toEqual([]);
  expect(chat.loading).toBe(false);
  expect(queue.queue).toEqual([]);
  expect(next.execute).not.toHaveBeenCalled();
});

it('never executes a malformed or idle queue on boot', () => {
  state = { ccguiChat: { key: 'P', queue: [{ id: '1', content: 'pending', queuedAt: 1 }], loading: false } };
  const idle = page('P');
  expect(idle.result.current.queue.queue).toHaveLength(1);
  expect(idle.execute).not.toHaveBeenCalled();
  idle.unmount();
  state = { ccguiChat: { key: 'P', queue: [{ id: '1', content: 'bad', queuedAt: 1, attachments: [{}] }] } };
  expect(page('P').result.current.queue.queue).toEqual([]);
});
