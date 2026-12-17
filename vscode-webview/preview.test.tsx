import { Providers, attachment } from './testPage';
import { render, renderHook, act, fireEvent, waitFor } from '@testing-library/react';
import { version } from '../package.json';
import { candidate } from '../scripts/upstream/candidate/source.json';
import SubagentList from '../webview/src/components/StatusPanel/SubagentList';
import EditDiffTopBar from '../webview/src/components/toolBlocks/EditDiffTopBar';
import App from '../webview/src/App';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import { readDialogDraft, writeDialogDraft } from '../webview/src/utils/dialogStateStorage';
import { readDraft, mirrorDraft } from '../webview/src/contexts/draftStorage';
import { useAttachmentPersistence } from '../webview/src/components/ChatInputBox/hooks/useAttachmentPersistence';

it('opens the bilingual VS Code release notes from the numeric welcome badge', async () => {
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  const badge = view.container.querySelector('.version-tag');
  if (!badge) throw new Error('Missing welcome version');
  expect(badge.textContent).toBe(candidate.tag.slice(1));
  expect(view.container.querySelector('.changelog-dialog')).toBeNull();
  fireEvent.click(badge);
  expect(view.container.querySelector('.changelog-version-badge')?.textContent).toBe('v' + version);
  const notes = view.container.querySelectorAll('.changelog-content');
  expect(notes).toHaveLength(2);
  for (const section of notes) expect(section.querySelector('li strong')).toBeTruthy();
});

it('closes unadapted writes and channel pickers at their actual controls', async () => {
  localStorage.setItem('model-selection-state', JSON.stringify({ currentProvider: 'codex' }));
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  expect(view.container.querySelector('.submit-button')).toBeTruthy();
  expect(view.container.querySelector('.button-area-left .codicon-settings')).toBeTruthy();
  expect(view.container.querySelector('.enhance-prompt-button')).toBeNull();
  expect(view.container.querySelector('.header-right .codicon-settings-gear')).toBeTruthy();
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
  expect(window.__ccguiPageState?.getState()).toMatchObject({ keep: true });
});

it('protects page identity when a second binding replaces this session', async () => {
  mirrorDraft('original');
  window.__ccguiBinding = 2;
  expect(await readDraft()).toBe('');
  const page = renderHook(() => useUIState(), { wrapper: Providers });
  await act(async () => {});
  await act(async () => page.result.current.setCurrentView('settings'));
  expect(page.result.current.currentView).toBe('settings');
  act(() => page.result.current.setSettingsInitialTab('hooks'));
  act(() => { window.dispatchEvent(new Event('ccgui-binding')); });
  expect(page.result.current.currentView).toBe('chat');
  expect(page.result.current.settingsInitialTab).toBeUndefined();
  act(() => page.result.current.setCurrentView('history'));
  expect(page.result.current.currentView).toBe('history');
});

it('exposes local tool details without invoking sidechain reads or reporting an IDE refresh as successful', async () => {
  const bridge = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const view = render(<>
    <SubagentList currentProvider="claude" currentSessionId="parent" subagents={[{
      id: 'agent', type: 'Task', description: 'local summary', messageIndex: 0, status: 'running',
    }]} />
    <EditDiffTopBar toggle={vi.fn()} row={{
      key: 'a', fileName: 'a.ts', filePath: 'a.ts', openPath: 'a.ts', displayPath: 'a.ts', edits: [],
      additions: 0, deletions: 0, isCompleted: false, isUnknown: true, isError: false, errorOutputs: [],
    }} />
  </>);
  fireEvent.click(view.getByText('local summary'));
  expect(bridge.mock.calls.filter(([name]) => name.startsWith('load_subagent_session'))).toHaveLength(0);
  expect(view.container.querySelector('.edit-actions .codicon-refresh')).toBeNull();
});

it('opens the Claude history list, scopes the rows and dispatches the selected session', async () => {
  const bridge = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  expect(bridge.mock.calls.some(([name]) => name.startsWith('get_claude_plan_usage'))).toBe(false);
  const history = view.container.querySelector('.codicon-history');
  if (!history) throw new Error('Missing history control');
  fireEvent.click(history);
  await waitFor(() => expect(bridge).toHaveBeenCalledWith('load_history_data:claude'));
  act(() => window.setHistoryData?.({ success: true, provider: 'claude', listId: 'list', sessions: [
    { sessionId: 's', provider: 'claude', title: 'Saved Claude session', messageCount: 2 },
    { sessionId: 'c', provider: 'codex', title: 'Different provider', messageCount: 3 },
  ] }));
  await waitFor(() => expect(view.container.querySelectorAll('.history-item')).toHaveLength(1));
  const row = view.container.querySelector('.history-item');
  if (!row) throw new Error('Missing Claude row');
  fireEvent.click(row);
  expect(bridge.mock.calls.find(([line]) => line.startsWith('load_session:'))?.[0]).toContain('"sessionId":"s"');
});

it('handles VS Code explorer drops, bounds host replies to the input and retires native image requests', async () => {
  const bridge = vi.fn<(payload: string) => boolean>().mockReturnValue(true);
  window.sendToJava = bridge;
  const view = render(<App />, { wrapper: Providers });
  await act(async () => {});
  const input = view.container.querySelector('.input-editable');
  if (!input) throw new Error('Missing editor');
  const transfer = new DataTransfer();
  transfer.setData('resourceurls', JSON.stringify(['file:///workspace/source%20file.ts']));
  const drag = (name: string, dataTransfer: DataTransfer) =>
    Object.assign(new Event(name, { cancelable: true, bubbles: true }), { dataTransfer });
  const guard = drag('dragover', transfer);
  document.dispatchEvent(guard);
  expect(guard.defaultPrevented).toBe(true);
  expect(bridge.mock.calls.some(([line]) => line.startsWith('paste_image_scope:'))).toBe(false);
  await act(async () => {
    fireEvent(input, drag('drop', transfer));
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  });
  expect(input.textContent).toContain('source file.ts');
  const bare = new DataTransfer();
  bare.setData('text/plain', 'src/note.ts');
  fireEvent(input, drag('drop', bare));
  const request = bridge.mock.calls.find(([line]) => line.startsWith('resolve_drop_paths:'))?.[0];
  if (!request) throw new Error('Missing drop resolution request');
  const { requestId } = JSON.parse(request.slice(request.indexOf(':') + 1));
  const insert = vi.fn();
  window.insertFileReferencesAtCursor = insert;
  act(() => window.onDropPathsResolved?.(JSON.stringify({ requestId: 'other', paths: ['/workspace/stale.ts'] })));
  expect(insert).toHaveBeenCalledTimes(0);
  const reply = JSON.stringify({ requestId, paths: ['/workspace/src/note.ts'] });
  act(() => {
    window.onDropPathsResolved?.(reply);
    window.onDropPathsResolved?.(reply);
  });
  expect(insert).toHaveBeenCalledExactlyOnceWith(['/workspace/src/note.ts']);
});
