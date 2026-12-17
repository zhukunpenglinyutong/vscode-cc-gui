/** Only these three operations use the daemon's file-based dialog protocol. */
export const dialogs = {
  permission: {
    prefix: 'request-', response: 'response-', show: 'showPermissionDialog',
    close: 'forceClosePermissionDialog', deny: { allow: false },
  },
  askUserQuestion: {
    prefix: 'ask-user-question-', response: 'ask-user-question-response-', show: 'showAskUserQuestionDialog',
    close: 'forceCloseAskUserQuestionDialog', deny: { answers: {} },
  },
  planApproval: {
    prefix: 'plan-approval-', response: 'plan-approval-response-', show: 'showPlanApprovalDialog',
    close: 'forceClosePlanApprovalDialog', deny: { approved: false, targetMode: 'default' },
  },
};

export type DialogKind = keyof typeof dialogs;
const kinds: DialogKind[] = ['permission', 'askUserQuestion', 'planApproval'];

function record(input: unknown): input is Record<string, unknown> {
  return typeof input === 'object' && input !== null && !Array.isArray(input);
}

export function parseDialogObject(raw: string): Record<string, unknown> | undefined {
  try {
    const data: unknown = JSON.parse(raw);
    return record(data) ? data : undefined;
  } catch {
    // A file watcher can see a request before the daemon finishes writing it.
    return undefined;
  }
}

function validQuestion(value: unknown): boolean {
  if (!record(value) || typeof (value.question ?? value.text) !== 'string') return false;
  if (value.id !== undefined && (typeof value.id !== 'string' || !value.id || value.id.length > 256)) return false;
  const options: unknown = value.options ?? value.choices ?? [];
  return Array.isArray(options) && options.every((option: unknown) =>
    typeof option === 'string' || (record(option) && typeof (option.label ?? option.value) === 'string'));
}

function dialogPayload(kind: DialogKind, data: Record<string, unknown>, requestId: string) {
  const { toolName, inputs, cwd, questions, plan, allowedPrompts, timestamp } = data;
  if (typeof toolName !== 'string' || !toolName || (cwd !== undefined && typeof cwd !== 'string')) return;
  switch (kind) {
    case 'permission':
      if (!record(inputs)) return;
      // Ignore correlation metadata from tool arguments. It may be user-supplied.
      const { __bridgeRequestId, ...visible } = inputs;
      return { channelId: requestId, toolName, inputs: visible, cwd: cwd ?? '' };
    case 'askUserQuestion':
      if (toolName !== 'AskUserQuestion' || !Array.isArray(questions) || !questions.length || !questions.every(validQuestion)) return;
      return { requestId, toolName, questions };
    case 'planApproval':
      if (toolName !== 'ExitPlanMode' || typeof plan !== 'string' || !Array.isArray(allowedPrompts)
        || !allowedPrompts.every((item: unknown) => record(item)
          && typeof item.tool === 'string' && typeof item.prompt === 'string')) return;
      return { requestId, toolName, plan, allowedPrompts, timestamp };
  }
}

export function identifyDialog(name: string, sessionId: string) {
  const kind = kinds.find(item => name.startsWith(dialogs[item].prefix + sessionId + '-'));
  if (!kind || !name.endsWith('.json')) return;
  const requestId = name.slice(dialogs[kind].prefix.length + sessionId.length + 1, -5);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) return;
  const response = dialogs[kind].response + sessionId + '-' + requestId + '.json';
  return { kind, requestId, response };
}

export function parseDialogRequest(raw: string, kind: DialogKind, requestId: string) {
  const data = parseDialogObject(raw);
  if (!data || data.requestId !== requestId || typeof data.timestamp !== 'string') return;
  const { bridgeRequestId, executionScope } = data;
  const startedAt = Date.parse(data.timestamp);
  if (!Number.isFinite(startedAt) || startedAt > Date.now()) return;
  const payload = dialogPayload(kind, data, requestId);
  if (payload) return { bridgeRequestId, executionScope, startedAt, payload };
}

const targetModes = new Set(['default', 'acceptEdits', 'auto', 'bypassPermissions']);

function validAnswers(value: unknown, questions: unknown): boolean {
  if (!record(value) || !Array.isArray(questions)) return false;
  // The UI accepts custom text in addition to the fixed options.
  return Object.entries(value).every(([key, answer]) => {
    const question: unknown = questions.find((item: unknown) => record(item) && (item.id ?? item.question ?? item.text) === key);
    if (!record(question)) return false;
    return question.multiSelect === true
      ? Array.isArray(answer) && answer.every((text: unknown) => typeof text === 'string')
      : typeof answer === 'string';
  });
}

export function parseDialogResponse(kind: DialogKind, data: Record<string, unknown>, payload: Record<string, unknown>) {
  const { allow, remember, answers, approved, targetMode = 'default', message } = data;
  switch (kind) {
    case 'permission':
      if (typeof allow !== 'boolean' || (remember !== undefined && typeof remember !== 'boolean')) return;
      return { result: { allow }, remember: allow && remember === true };
    case 'askUserQuestion':
      if (record(answers) && validAnswers(answers, payload.questions)) {
        return { result: Object.keys(answers).length ? { answers } : dialogs.askUserQuestion.deny };
      }
      return;
    case 'planApproval':
      if (typeof approved !== 'boolean' || typeof targetMode !== 'string' || !targetModes.has(targetMode)
        || (message !== undefined && typeof message !== 'string')) return;
      return { result: { approved, targetMode: approved ? targetMode : 'default', message },
        approvedMode: approved ? targetMode : undefined };
  }
}
