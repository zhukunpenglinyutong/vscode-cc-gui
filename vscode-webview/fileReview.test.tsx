import { fireEvent, render } from '@testing-library/react';
import { sent } from './testPage';
import i18n from '../webview/src/i18n/config';
import StatusPanel from '../webview/src/components/StatusPanel/StatusPanel';
import { useFileUndo } from '../webview/src/hooks/useFileUndo';
import { buildSessionFileLedger } from '../webview/src/utils/sessionFileLedger';

function Review({ provider }: { provider:string }) {
  const fileUndo = useFileUndo({ provider, sessionId:'original', providerRef:{current:provider},
    sessionIdRef:{current:'original'}, onUndoFile:vi.fn(), onUndoFiles:vi.fn() });
  const files = buildSessionFileLedger([{ agentId:'main', toolUseId:'edit-1', toolName:'Edit',
    filePath:'/P/one.txt', oldString:'old', newString:'new' }]);
  return <StatusPanel currentProvider={provider} currentSessionId="original" todos={[]} subagents={[]}
    fileChanges={files} fileUndo={fileUndo} />;
}

it.each(['claude','opencode','codex'])('opens a %s diff while limiting undo to supported channels', provider => {
  const view = render(<Review provider={provider} />);
  fireEvent.click(view.getByText(i18n.t('statusPanel.editsTab')));
  fireEvent.click(view.getByTitle(i18n.t('statusPanel.showDiff')));
  expect(window.sendToJava).toHaveBeenCalledWith(expect.stringMatching(/^show_editable_diff:.*one\.txt/));
  const discard = view.queryByTitle(i18n.t('statusPanel.discardAll'));
  if (provider === 'opencode') {
    expect(discard).toBeNull();
    expect(view.queryByTitle(i18n.t('statusPanel.undoChanges'))).toBeNull();
    return;
  }
  if (!discard) throw new Error('Missing discard action');
  fireEvent.click(discard);
  expect(sent.mock.calls).toHaveLength(0);
  fireEvent.click(view.getByText(i18n.t('common.confirm')));
  expect(sent).toHaveBeenCalledWith(expect.stringMatching(/^undo_all_file_changes:.*"toolUseId":"edit-1"/));
});
