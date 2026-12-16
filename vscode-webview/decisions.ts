type Dialog = { dialogToken?: string; deadlineMs?: number; requestId?: string; channelId?: string };

const decisions = new WeakSet<Dialog>();

// Returning false keeps the dialog and its draft live. A matching forceClose
// from the host advances the queue. No second submission is allowed between
// the decision acknowledgement and delivery of the close.
export function submitDecision(
  event: 'permission_decision' | 'ask_user_question_response' | 'plan_approval_response',
  id: string, current: Dialog | null, payload: string, failed: () => void,
): false {
  if (!current?.dialogToken || id !== (current.channelId ?? current.requestId)
    || !current.deadlineMs || !Number.isFinite(current.deadlineMs) || current.deadlineMs <= Date.now()
    || decisions.has(current)) return false;
  if (!window.__ccguiRequest) {
    failed();
    return false;
  }
  decisions.add(current);
  const generation = window.__ccguiBinding;
  void window.__ccguiRequest(event + ':' + payload).catch(() => false).then(accepted => {
    if (accepted) return;
    decisions.delete(current);
    if (generation === window.__ccguiBinding) failed();
  });
  return false;
}
