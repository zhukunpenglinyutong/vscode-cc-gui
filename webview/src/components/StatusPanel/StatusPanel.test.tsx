import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import StatusPanel from './StatusPanel';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe('StatusPanel', () => {
  it.each([
    ['codex', 'statusPanel.todoTab'],
    ['claude', 'statusPanel.tasksTab'],
  ])('uses the provider-specific todo label for %s', (currentProvider, expectedLabel) => {
    render(
      <StatusPanel
        todos={[]}
        fileChanges={[]}
        subagents={[]}
        currentProvider={currentProvider}
      />,
    );

    expect(screen.getByText(expectedLabel)).toBeTruthy();
  });
});

function makePanel() {
  const onUndoFile = vi.fn();
  const onDiscardAll = vi.fn();
  const fileChanges = ['a.ts', 'b.ts', 'c.ts'].map((fileName) => ({
    fileName, filePath: '/' + fileName, status: 'M' as const, additions: 1, deletions: 1,
    operations: [{
      oldString: 'before', newString: 'after', toolName: 'Edit',
      toolUseId: fileName, additions: 1, deletions: 1,
    }],
  }));
  const send = vi.fn();
  window.sendToJava = send;
  window.addToast = vi.fn();
  const props = { todos: [], subagents: [], currentProvider: 'claude', currentSessionId: 's1', fileChanges, onUndoFile, onDiscardAll };
  const { rerender } = render(<StatusPanel {...props} />);
  fireEvent.click(screen.getByText('statusPanel.editsTab'));
  const start = () => {
    fireEvent.click(screen.getByTitle('statusPanel.discardAll'));
    fireEvent.click(screen.getByText('common.confirm'));
    const payload: string = send.mock.calls.at(-1)?.[0];
    return JSON.parse(payload.slice(payload.indexOf(':') + 1));
  };
  return { onUndoFile, onDiscardAll, start, switchPage: () => rerender(<StatusPanel {...props} currentSessionId="s2" />) };
}

it('reports partial undo and retains the conflicting file for review', () => {
  const { onUndoFile, onDiscardAll, start } = makePanel();
  const { requestId } = start();
  const reply = {
    requestId, success: false, count: 2, results: [
      { filePath: '/a.ts', status: 'success', success: true },
      { filePath: '/b.ts', status: 'conflict', success: false, error: 'dirty' },
      { filePath: '/c.ts', status: 'success', success: true },
    ],
  };
  act(() => window.onUndoAllFileResult?.(JSON.stringify(reply)));
  expect(onUndoFile.mock.calls).toEqual([['/a.ts'], ['/c.ts']]);
  expect(onDiscardAll).not.toHaveBeenCalled();
  expect(window.addToast).toHaveBeenCalledWith('statusPanel.discardAllFailed', 'error');
  act(() => window.onUndoAllFileResult?.(JSON.stringify(reply)));
  expect(onUndoFile).toHaveBeenCalledTimes(2);
  expect(requestId).toBeTruthy();
});

it('ignores replies from another request or a previous session', () => {
  const { start, switchPage, onDiscardAll, onUndoFile } = makePanel();
  const { requestId, files } = start();
  const result = {
    success: true, count: files.length, results: files.map(({ filePath }: { filePath: string }) => (
      { filePath, success: true, status: 'success' }
    )),
  };
  act(() => window.onUndoAllFileResult?.(JSON.stringify({ ...result, requestId: 'stale' })));
  switchPage();
  act(() => window.onUndoAllFileResult?.(JSON.stringify({ ...result, requestId })));
  expect(onDiscardAll).not.toHaveBeenCalled();
  expect(onUndoFile).not.toHaveBeenCalled();
});

it('confirms a single file only after a matching, successful receipt', () => {
  const { onUndoFile } = makePanel();
  fireEvent.click(screen.getAllByTitle('statusPanel.undoChanges')[0]);
  fireEvent.click(screen.getByText('statusPanel.confirmUndo'));
  expect(onUndoFile).not.toHaveBeenCalled();
  const payload = vi.mocked(window.sendToJava!).mock.calls[0][0];
  const request = JSON.parse(payload.slice(payload.indexOf(':') + 1));
  expect(request).toMatchObject({
    sessionId: 's1', provider: 'claude', filePath: '/a.ts', operations: [{ toolUseId: 'a.ts' }],
  });
  const reply = { requestId: request.requestId, filePath: '/a.ts', status: 'success', success: true };
  act(() => window.onUndoFileResult?.(JSON.stringify({ ...reply, requestId: 'wrong' })));
  expect(onUndoFile).not.toHaveBeenCalled();
  act(() => window.onUndoFileResult?.(JSON.stringify(reply)));
  expect(onUndoFile.mock.calls).toEqual([['/a.ts']]);
});

it('times out without automatically retrying or applying a late result', () => {
  vi.useFakeTimers();
  try {
    const { start, onUndoFile, onDiscardAll } = makePanel();
    const { requestId } = start();
    act(() => vi.advanceTimersByTime(31_000));
    expect(window.sendToJava).toHaveBeenCalledTimes(1);
    expect(window.addToast).toHaveBeenCalledWith('statusPanel.discardAllFailed', 'error');
    act(() => window.onUndoAllFileResult?.(JSON.stringify({ requestId, success: true })));
    expect(onUndoFile).not.toHaveBeenCalled();
    expect(onDiscardAll).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('requires a successful result for every requested item before clearing the panel', () => {
  const { start, onDiscardAll } = makePanel();
  const { requestId, files } = start();
  const results = files.map(({ filePath }: { filePath: string }) => ({ filePath, status: 'success', success: true }));
  act(() => window.onUndoAllFileResult?.(JSON.stringify({ requestId, success: true, results })));
  expect(onDiscardAll).toHaveBeenCalledOnce();
  expect(window.addToast).toHaveBeenCalledWith('statusPanel.discardAllSuccess', 'success');
});
