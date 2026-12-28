import { act, fireEvent, render, renderHook } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import { Providers, attachment, sent } from './testPage';
import { isQueueRow } from './queueRecovery';
import { readPageState, savePageState } from './pageState';
import { MessageList } from '../webview/src/components/MessageList';
import { reconcileMessageKeys } from '../webview/src/utils/messageUtils';
import { useAppChatController } from '../webview/src/useAppChatController';
import { useModelProviderState } from '../webview/src/hooks/useModelProviderState';
import { useMessages } from '../webview/src/contexts/MessagesContext';
import { makeQuoteToken, pruneQuoteRegistry, registerQuote } from '../webview/src/components/ChatInputBox/utils/quoteRegistry';
import type { Attachment } from '../webview/src/components/ChatInputBox/types';

const other = { ...attachment, id: 'other', fileName: 'other.png', data: 'dHdv' };

function mount() {
  return renderHook((selectedModel: string) => {
    const { t } = useTranslation();
    const model = useModelProviderState({ t, addToast: vi.fn() });
    const controller = useAppChatController({
      model: { ...model, selectedModel, currentSdkInstalled: true, sdkStatusLoading: false },
      applyHistoryModel: vi.fn(), setPermissionDialogTimeoutSeconds: vi.fn(),
    });
    return { ...controller, ...useMessages(), t };
  }, { wrapper: Providers, initialProps: window.__INITIAL_TAB_PROVIDER__ === 'codex' ? 'gpt-5.4' : 'claude-opus-5' });
}

function draft(accept = true) {
  let content = 'draft';
  let attachments: Attachment[] = [attachment];
  return {
    clear: vi.fn(), focus: vi.fn(), hasContent: () => true,
    getValue: () => content, setValue: (next: string) => { content = next; },
    getFileTags: () => [], getAttachments: () => attachments,
    setAttachments: (next: Attachment[]) => { if (accept) attachments = next; return accept; },
    canApplyAttachments: () => true, hasPendingImagePastes: () => false,
  };
}

function turn(turnId?: string) {
  window.dispatchEvent(new CustomEvent('ccgui-turn', { detail: { turnId } }));
}

it.each([
  { provider: 'codex', model: 'gpt-6.3-astra', expected: 'gpt-6.3-astra' },
  { provider: 'claude', model: 'claude-opus-5', expected: 'claude-opus-5[1m]' },
])('applies the default Claude 1M setting only to Claude when sending with $provider', async ({ provider, model, expected }) => {
  window.__INITIAL_TAB_PROVIDER__ = provider;
  const page = mount();
  await act(async () => {});
  page.rerender(model);
  sent.mockResolvedValueOnce(false);
  await act(async () => page.result.current.handleSubmit('keep on refusal'));
  expect(sent).toHaveBeenCalledTimes(1);
  const [line] = sent.mock.calls[0];
  expect(line).toMatch(/^send_message:/);
  const payload: unknown = JSON.parse(line.slice('send_message:'.length));
  expect(payload).toMatchObject({ provider, model: expected });
  expect(page.result.current.messageQueue).toMatchObject([{ content: 'keep on refusal' }]);
  expect(page.result.current.messages).toHaveLength(0);
});

it('keeps the edited queue identity across draft reload, attachment merge and reorder', async () => {
  const page = mount();
  await act(async () => {});
  const input = draft();
  page.result.current.chatInputRef.current = input;
  act(() => page.result.current.setLoading(true));
  act(() => {
    page.result.current.handleSubmit('first');
    page.result.current.handleSubmit('second', [other]);
  });
  const [first, second] = page.result.current.messageQueue;
  act(() => page.result.current.reorderMessageQueue([second.id, first.id]));
  act(() => page.result.current.handleEditQueuedMessage(second.id));
  expect(page.result.current.messageQueue).toEqual([first]);
  expect(input.getAttachments()).toEqual([attachment, other]);
  expect(input.getValue()).toBe('draft\n\nsecond');
  page.unmount();
  const reload = mount();
  await act(async () => {});
  act(() => reload.result.current.setLoading(true));
  act(() => reload.result.current.handleSubmit(input.getValue() + '!', input.getAttachments()));
  expect(reload.result.current.messageQueue).toMatchObject([
    { id: second.id, queuedAt: second.queuedAt, content: 'draft\n\nsecond!', attachments: [attachment, other] },
    { id: first.id, manual: true },
  ]);
  await act(async () => reload.result.current.setLoading(false));
  expect(sent).toHaveBeenCalledTimes(1);
  expect(sent.mock.calls[0][0]).toContain(JSON.stringify(second.id));
  expect(reload.result.current.messageQueue).toMatchObject([{ id: first.id }]);
});

it('retains both the queue and the unsent draft when attachment restoration is refused', async () => {
  const { result } = mount();
  await act(async () => {});
  const input = draft(false);
  result.current.chatInputRef.current = input;
  act(() => result.current.setLoading(true));
  act(() => result.current.handleSubmit('keep', [other]));
  const before = result.current.messageQueue;
  act(() => result.current.handleEditQueuedMessage(before[0].id));
  expect(result.current.messageQueue).toEqual(before);
  expect(input.getValue()).toBe('draft');
  expect(input.getAttachments()).toEqual([attachment]);
});

it('waits for the owning terminal event even after a successful stop and an early loading reset', async () => {
  const { result } = mount();
  await act(async () => {});
  act(() => { turn('running'); result.current.setLoading(true); });
  act(() => result.current.handleSubmit('queued', [other]));
  const [row] = result.current.messageQueue;
  await act(async () => { result.current.handleSendQueuedMessage?.(row.id); });
  await act(async () => result.current.setLoading(false));
  expect(sent).toHaveBeenCalledExactlyOnceWith('interrupt_session:');
  await act(async () => turn());
  expect(sent).toHaveBeenCalledTimes(2);
  expect(sent.mock.calls[1][0]).toContain(JSON.stringify(row.id));
});

it('keeps the selected row manual after a refused stop even if the turn then ends', async () => {
  const { result } = mount();
  await act(async () => {});
  act(() => result.current.setLoading(true));
  act(() => result.current.handleSubmit('first', [other]));
  const [row] = result.current.messageQueue;
  sent.mockResolvedValueOnce(false);
  await act(async () => { result.current.handleSendQueuedMessage?.(row.id); });
  await act(async () => result.current.setLoading(false));
  expect(sent).toHaveBeenCalledExactlyOnceWith('interrupt_session:');
  expect(result.current.messageQueue).toMatchObject([{ ...row, manual: true }]);
});

it('keeps one pending row until the receipt and retries the original quote, files and client id only once', async () => {
  const page = mount();
  const { result } = page;
  await act(async () => {});
  act(() => result.current.setLoading(true));
  const token = makeQuoteToken(registerQuote('from original'));
  act(() => {
    result.current.handleSubmit('same', [attachment]);
    result.current.handleSubmit('same' + token, [other]);
  });
  const [first, selected] = result.current.messageQueue;
  act(() => result.current.reorderMessageQueue([selected.id, first.id]));
  pruneQuoteRegistry(new Set());
  await act(async () => { result.current.handleSendQueuedMessage?.(selected.id); });
  let settle: ((accepted: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  await act(async () => result.current.setLoading(false));
  expect(sent.mock.calls[1][0]).toContain('"clientMessageId":' + JSON.stringify(selected.id));
  expect(sent.mock.calls[1][0]).toContain('from original');
  expect(result.current.messageQueue).toMatchObject([{ ...selected, status: 'sending' }, first]);
  expect(readPageState().queue).toEqual(result.current.messageQueue);
  await act(async () => { settle?.(false); });
  expect(result.current.messageQueue).toMatchObject([{ ...selected, manual: true }, first]);
  page.rerender('claude-sonnet-4-6');
  expect(sent).toHaveBeenCalledTimes(2);
  await act(async () => {
    result.current.handleSendQueuedMessage?.(selected.id);
    result.current.handleSendQueuedMessage?.(selected.id);
  });
  expect(sent).toHaveBeenCalledTimes(3);
  expect(sent.mock.calls[2][0]).toContain('"clientMessageId":' + JSON.stringify(selected.id));
  expect(sent.mock.calls[2][0]).toContain('other.png');
  expect(result.current.messageQueue).toEqual([first]);
});

it('keeps an orphan receipt at the start of a page off a later edit with a reused id', async () => {
  const { result } = mount();
  await act(async () => {});
  act(() => result.current.setMessages([
    { type: 'user', raw: { content: [{ type: 'tool_result', tool_use_id: 'shared', content: 'previous' }] } },
    { type: 'user', content: 'new turn' },
    { type: 'assistant', raw: { content: [{ type: 'tool_use', id: 'shared', name: 'Edit',
      input: { file_path: '/P/one.ts', old_string: 'a', new_string: 'b' } }] } },
  ]));
  const index = result.current.mergedMessages.findIndex(item => item.type === 'assistant');
  expect(index).toBeGreaterThanOrEqual(0);
  expect(result.current.findToolResult('shared', index)).toBeNull();
  expect(result.current.filteredFileChanges).toEqual([]);
});

it('groups same-file edits with out-of-order results while keeping every applied operation in the ledger', async () => {
  const { result } = mount();
  await act(async () => {});
  act(() => result.current.setMessages([
    { type: 'user', content: 'update one' },
    { type: 'assistant', raw: { content: [
      { type: 'tool_use', id: 'one', name: 'Edit', input: { file_path: '/P/one.ts', old_string: 'a', new_string: 'b' } },
      { type: 'tool_use', id: 'two', name: 'Edit', input: { file_path: '/P/one.ts', old_string: 'c', new_string: 'd' } },
      { type: 'tool_use', id: 'bad', name: 'Edit', input: { file_path: '/P/one.ts', old_string: 'e', new_string: 'f' } },
    ] } },
    { type: 'user', raw: { content: [
      { type: 'tool_result', tool_use_id: 'bad', content: 'refused', is_error: true },
      { type: 'tool_result', tool_use_id: 'two', content: 'success' },
      { type: 'tool_result', tool_use_id: 'one', content: 'success' },
    ] } },
  ]));
  const { t, mergedMessages: messages, getMessageText, getContentBlocks, findToolResult } = result.current;
  const ledger = structuredClone(result.current.filteredFileChanges);
  expect(ledger).toMatchObject([{ filePath: '/P/one.ts', operations: [
    { ledgerKey: expect.stringContaining('"one"'), oldString: 'a', newString: 'b' },
    { ledgerKey: expect.stringContaining('two'), oldString: 'c', newString: 'd' },
  ] }]);
  const { container } = render(<MessageList messages={messages} messageKeys={reconcileMessageKeys(messages, undefined, 'test').keys}
    streamingActive={false} isThinking={false} loading={false} loadingStartTime={null} t={t}
    getMessageText={getMessageText} getContentBlocks={getContentBlocks} findToolResult={findToolResult}
    extractMarkdownContent={getMessageText} messagesEndRef={{ current: null }} currentProvider="claude" />);
  const header = container.querySelector('.edit-group-header');
  const toggle = container.querySelector('.edit-line-toggle');
  if (!header || !toggle) throw new Error('Missing edit controls');
  expect(container.querySelectorAll('.file-list-item')).toHaveLength(1);
  fireEvent.click(toggle);
  expect(container.querySelector('.edit-preview')?.textContent).toContain('refused');
  fireEvent.click(header);
  expect(container.querySelector('.file-list-item')).toBeNull();
  fireEvent.click(header);
  expect(result.current.filteredFileChanges).toEqual(ledger);
  expect(sent).toHaveBeenCalledTimes(0);
});

it('drops the previous client identity after the edited draft is explicitly cleared', async () => {
  const { result } = mount();
  await act(async () => {});
  result.current.chatInputRef.current = draft();
  act(() => result.current.setLoading(true));
  act(() => result.current.handleSubmit('unsent'));
  const [row] = result.current.messageQueue;
  act(() => result.current.handleEditQueuedMessage(row.id));
  expect(readPageState().queueEdit).toMatchObject({ id: row.id });
  savePageState({ draft: '', attachments: [] });
  act(() => result.current.handleSubmit('replacement'));
  expect(result.current.messageQueue[0].id === row.id).toBe(false);
});

it('recovers an in-flight Codex queue row without re-posting it or applying a stale refusal', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const page = mount();
  await act(async () => {});
  const file = { displayPath: 'first.ts', absolutePath: '/P/first.ts' };
  page.result.current.chatInputRef.current = { ...draft(), getFileTags: () => [file] };
  act(() => { turn('old'); page.result.current.setLoading(true); });
  act(() => page.result.current.handleSubmit('/plan @first.ts', [other]));
  const [row] = page.result.current.messageQueue;
  page.result.current.chatInputRef.current = draft();
  await act(async () => { page.result.current.handleSendQueuedMessage?.(row.id); });
  expect(sent).toHaveBeenCalledExactlyOnceWith('codex_abort_turn:');
  let settle: ((accepted: boolean) => void) | undefined;
  sent.mockResolvedValueOnce(true).mockReturnValueOnce(new Promise(resolve => { settle = resolve; }));
  await act(async () => { turn(); page.result.current.setLoading(false); });
  expect(sent).toHaveBeenCalledTimes(3);
  expect(sent.mock.calls[1][0]).toContain('codex_update_settings:');
  const line = sent.mock.calls[2][0];
  expect(JSON.parse(line.slice(line.indexOf(':') + 1))).toMatchObject({
    provider: 'codex', model: 'gpt-5.4', clientMessageId: row.id, text: '@first.ts', fileTags: [file],
    attachments: [{ fileName: other.fileName, data: other.data }],
  });
  page.unmount();
  const reload = mount();
  await act(async () => {});
  expect(reload.result.current.messageQueue).toMatchObject([{ ...row, manual: true }]);
  act(() => reload.result.current.setMessages([{ type: 'user', content: '@first.ts', raw: { clientMessageId: row.id } }]));
  await act(async () => { settle?.(false); });
  expect(reload.result.current.messageQueue).toEqual([]);
  expect(sent).toHaveBeenCalledTimes(3);
});

it('retains the editable file chips across a refused direct send and page reload', async () => {
  const page = mount();
  await act(async () => {});
  const file = { displayPath: 'one.ts', absolutePath: '/P/one.ts' };
  const metadata = {
    draftContent: 'read @one.ts',
    draftFileReferences: { 'one.ts': file.absolutePath },
    draftFileSpans: [{ ...file, offset: 5 }],
    fileTags: [file],
  };
  sent.mockResolvedValueOnce(false);
  await act(async () => page.result.current.handleSubmit('read @/P/one.ts', [other], metadata));
  expect(page.result.current.messages).toEqual([]);
  page.unmount();
  const reload = mount();
  await act(async () => {});
  expect(reload.result.current.messageQueue).toMatchObject([{
    ...metadata, content: 'read @/P/one.ts', attachments: [other], manual: true,
  }]);
  expect(sent).toHaveBeenCalledTimes(1);
});

it('retries a refused direct Codex send with its original skill selection', async () => {
  window.__INITIAL_TAB_PROVIDER__ = 'codex';
  const { result } = mount();
  await act(async () => {});
  const skills = [{ name: 'inspect', path: '/P/.agents/skills/inspect/SKILL.md' }];
  sent.mockRejectedValueOnce(new Error('offline'));
  await act(async () => result.current.handleSubmit('$inspect this', undefined, { skills }));
  const [row] = result.current.messageQueue;
  expect(row).toMatchObject({ manual: true, skills });
  await act(async () => { result.current.handleSendQueuedMessage?.(row.id); });
  expect(result.current.messageQueue).toEqual([]);
  expect(sent).toHaveBeenCalledTimes(2);
  expect(sent.mock.calls[1][0]).toContain('"skills":' + JSON.stringify(skills));
});

it.each(['claude', 'codex'])('keeps later submissions behind a slow refused %s send until explicit retry', async provider => {
  window.__INITIAL_TAB_PROVIDER__ = provider;
  window.__minAcceptedUpdateSequence = 0;
  const { result } = mount();
  await act(async () => {});
  let finish: ((ok: boolean) => void) | undefined;
  sent.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  act(() => {
    const submit = result.current.handleSubmit;
    submit('first', [attachment]);
    submit('second', [other]);
  });
  expect(sent).toHaveBeenCalledTimes(1);
  const { handoff } = readPageState();
  if (!isQueueRow(handoff)) throw new Error('Missing pending handoff');
  const { id } = handoff;
  const [second] = result.current.messageQueue;
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 9000);
  try {
    act(() => {
      result.current.setMessages(rows => rows.map(row => ({ ...row })));
      window.showLoading?.(false);
      window.onStreamEnd?.(-1, 'previous');
    });
    expect(result.current.loading).toBe(true);
    expect(sent).toHaveBeenCalledTimes(1);
    await act(async () => finish?.(false));
    expect(result.current.messages).toEqual([]);
    expect(result.current.loading).toBe(false);
    expect(result.current.messageQueue).toMatchObject([
      { id, manual: true, content: 'first', attachments: [attachment] },
      { id: second.id, content: 'second', attachments: [other] },
    ]);
    expect(sent).toHaveBeenCalledTimes(1);
    await act(async () => result.current.handleSendQueuedMessage?.(result.current.messageQueue[0].id));
    expect(sent).toHaveBeenCalledTimes(2);
    expect(sent.mock.calls[1][0]).toContain('"text":"first"');
    expect(result.current.messageQueue).toEqual([second]);
    act(() => window.onStreamStart?.(false, undefined, undefined, 'live'));
    act(() => window.onStreamEnd?.(1, 'previous'));
    expect(sent).toHaveBeenCalledTimes(2);
    await act(async () => window.onStreamEnd?.(2, 'live'));
    expect(sent).toHaveBeenCalledTimes(3);
    expect(sent.mock.calls[2][0]).toContain('"text":"second"');
  } finally {
    clock.mockRestore();
  }
});

it('does not send dependent prompts when the refused head is removed for editing', async () => {
  const { result } = mount();
  await act(async () => {});
  sent.mockResolvedValueOnce(false);
  await act(async () => {
    result.current.handleSubmit('first', [attachment]);
    result.current.handleSubmit('depends on first', [other]);
  });
  const [first, second] = result.current.messageQueue;
  result.current.chatInputRef.current = draft();
  await act(async () => result.current.handleEditQueuedMessage(first.id));
  expect(sent).toHaveBeenCalledTimes(1);
  expect(result.current.messageQueue).toMatchObject([{ ...second, manual: true }]);
  await act(async () => result.current.handleSendQueuedMessage?.(second.id));
  expect(sent).toHaveBeenCalledTimes(2);
  expect(result.current.messageQueue).toEqual([]);
});
