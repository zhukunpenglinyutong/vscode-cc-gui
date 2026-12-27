import { fireEvent, render } from '@testing-library/react';
import './testPage';
import i18n from '../webview/src/i18n/config';
import SubagentProcessError from '../webview/src/components/StatusPanel/SubagentProcessError';
import SubagentList from '../webview/src/components/StatusPanel/SubagentList';
import { extractConversationIds, parseGeminiSubagentStates } from '../webview/src/utils/subagentResult';

it('expands an Antigravity child using the parent and the deduplicated launch order', () => {
  const first = 'aaaaaaaa-2222-2222-2222-222222222222';
  const second = 'bbbbbbbb-3333-3333-3333-333333333333';
  const children = extractConversationIds('conversationId=' + first + '\nconversationId=' + first + '\nconversation_id=' + second);
  expect(children).toEqual([first, second]);
  const [idle] = parseGeminiSubagentStates(JSON.stringify({ conversationId: second.toUpperCase(), state: 'idle' }));
  expect(idle.conversationId).toBe(children[1]);
  const send = vi.fn<(line: string) => boolean>().mockReturnValue(true);
  window.sendToJava = send;
  const view = render(<SubagentList currentProvider="gemini" currentSessionId="parent" subagents={[{
    id: 'call--1', agentId: children[1], type: 'Task', description: 'child', messageIndex: 0, status: 'completed',
  }]} />);
  fireEvent.click(view.getByRole('button'));
  const [payload] = send.mock.calls[0];
  expect(payload).toMatch(/^load_subagent_session:/);
  expect(JSON.parse(payload.slice(payload.indexOf(':') + 1))).toMatchObject({
    sessionId: 'parent', provider: 'gemini', toolUseId: 'call--1', agentId: second,
  });
});

it('hides a pending Gemini lookup and translates both terminal errors', () => {
  const pending = { success: false, provider: 'gemini', error: 'gemini_history_unverified' };
  const view = render(<SubagentProcessError history={{ ...pending, status: 'running' }} />);
  expect(view.container.textContent).toBe('');
  view.rerender(<SubagentProcessError history={{ ...pending, status: 'error' }} />);
  expect(view.container.textContent).toBe(i18n.t('subagent.process.unverified'));
  view.rerender(<SubagentProcessError history={{ ...pending, status: 'error', error: 'gemini_child_stopped' }} />);
  expect(view.container.textContent).toBe(i18n.t('subagent.process.stopped'));
});
