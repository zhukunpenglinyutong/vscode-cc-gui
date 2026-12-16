import type { UseWindowCallbacksOptions } from '../../useWindowCallbacks';
import { sendBridgeEvent } from '../../../utils/bridge';
import { isRecord } from '../../../contexts/pageState';
import type { Question, QuestionOption } from '../../../components/AskUserQuestionDialog';

type PermissionCallbacks = Pick<UseWindowCallbacksOptions,
  | 'openPermissionDialog' | 'openAskUserQuestionDialog' | 'openPlanApprovalDialog'
  | 'forceClosePermissionDialog' | 'forceCloseAskUserQuestionDialog' | 'forceClosePlanApprovalDialog'
>;

function normalizeQuestion(raw: unknown): Question | null {
  if (!isRecord(raw)) return null;
  const questionText = typeof raw.question === 'string' ? raw.question : (typeof raw.text === 'string' ? raw.text : '');
  const header = typeof raw.header === 'string' ? raw.header : '';
  const multiSelect = typeof raw.multiSelect === 'boolean' ? raw.multiSelect : false;
  const rawOptions = Array.isArray(raw.options) ? raw.options : (Array.isArray(raw.choices) ? raw.choices : []);
  const options: QuestionOption[] = rawOptions
    .map((opt: unknown): QuestionOption | null => {
      if (typeof opt === 'string') return { label: opt, description: '' };
      if (!isRecord(opt)) return null;
      const label = typeof opt.label === 'string' ? opt.label : (typeof opt.value === 'string' ? opt.value : '');
      const description = typeof opt.description === 'string' ? opt.description : '';
      if (!label) return null;
      return { label, description };
    })
    .filter((option): option is QuestionOption => option !== null);
  if (!questionText) return null;
  return { question: questionText, header, options, multiSelect };
}

function parseRequest(json: string) {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return;
  }
  if (!isRecord(data) || typeof data.toolName !== 'string' || !data.toolName) return;
  const { dialogToken, deadlineMs, toolName } = data;
  if (dialogToken !== undefined && typeof dialogToken !== 'string') return;
  if (deadlineMs !== undefined && typeof deadlineMs !== 'number') return;
  if (window.__ccguiRequest && (!dialogToken || !deadlineMs || !Number.isFinite(deadlineMs) || deadlineMs <= Date.now())) return;
  return { data, identity: { dialogToken, deadlineMs, toolName } };
}

export function registerPermissionCallbacks(options: PermissionCallbacks): void {
  const {
    openPermissionDialog,
    openAskUserQuestionDialog,
    openPlanApprovalDialog,
  } = options;

  window.showPermissionDialog = json => {
    const parsed = parseRequest(json);
    if (!parsed) return;
    const { inputs, channelId, cwd, suggestions } = parsed.data;
    if (!isRecord(inputs) || typeof channelId !== 'string' || !channelId) return;
    if (cwd !== undefined && typeof cwd !== 'string') return;
    openPermissionDialog({ ...parsed.identity, inputs, channelId, cwd, suggestions });
  };
  window.showAskUserQuestionDialog = json => {
    const parsed = parseRequest(json);
    if (!parsed) return;
    const { requestId, questions } = parsed.data;
    if (typeof requestId !== 'string' || !requestId || !Array.isArray(questions)) return;
    const normalized = questions.map(normalizeQuestion).filter((item): item is Question => item !== null);
    if (window.__ccguiRequest && (!normalized.length || normalized.length !== questions.length)) return;
    openAskUserQuestionDialog({ ...parsed.identity, requestId, questions: normalized });
  };
  window.showPlanApprovalDialog = json => {
    const parsed = parseRequest(json);
    if (!parsed) return;
    const { requestId, plan, allowedPrompts, timestamp } = parsed.data;
    if (typeof requestId !== 'string' || !requestId || (plan !== undefined && typeof plan !== 'string')) return;
    if (timestamp !== undefined && typeof timestamp !== 'string') return;
    if (allowedPrompts !== undefined && (!Array.isArray(allowedPrompts)
      || !allowedPrompts.every((item: unknown) => isRecord(item)
        && typeof item.tool === 'string' && typeof item.prompt === 'string'))) return;
    openPlanApprovalDialog({ ...parsed.identity, requestId, plan, allowedPrompts, timestamp });
  };

  const close = (name: 'forceClosePermissionDialog' | 'forceCloseAskUserQuestionDialog' | 'forceClosePlanApprovalDialog') =>
    (targetId?: string | null, dialogToken?: string) => {
      if (window.__ccguiRequest && (typeof targetId !== 'string' || !targetId
        || typeof dialogToken !== 'string' || !dialogToken)) return;
      options[name](targetId ?? null, dialogToken);
      // Acknowledge only after the exact close has reached the live handler.
      if (dialogToken) sendBridgeEvent('dialog_delivery_ack', JSON.stringify({
        functionName: name, targetId: targetId ?? null, dialogToken,
      }));
    };
  window.forceClosePermissionDialog = close('forceClosePermissionDialog');
  window.forceCloseAskUserQuestionDialog = close('forceCloseAskUserQuestionDialog');
  window.forceClosePlanApprovalDialog = close('forceClosePlanApprovalDialog');

  const callbacks = {
    permission: { show: window.showPermissionDialog, close: window.forceClosePermissionDialog },
    askUserQuestion: { show: window.showAskUserQuestionDialog, close: window.forceCloseAskUserQuestionDialog },
    planApproval: { show: window.showPlanApprovalDialog, close: window.forceClosePlanApprovalDialog },
  };
  const pending = window.__pendingDialogEvents ?? [];
  window.__pendingDialogEvents = [];
  for (const event of pending) {
    if (event.type === 'show') {
      callbacks[event.kind].show(event.payload);
    } else {
      callbacks[event.kind].close(event.targetId, event.dialogToken);
    }
  }
}
