/**
 * File-system IPC primitives for permission communication with the extension host.
 * Handles request/response file exchange for permissions, questions, and plan approval.
 */
import { writeFileSync, readFileSync, existsSync, unlinkSync, mkdirSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import { randomUUID } from 'crypto';
import { getRequestId, isRequestCancelled } from './utils/request-context.js';

// Only the runtime wrapper or its asynchronous context may identify an owner.
// A tool input and the last active runtime have no authority to route a dialog.
export function resolveBridgeRequestId(explicitId) {
  const owner = explicitId ?? getRequestId();
  return typeof owner === 'string' && owner.trim() ? owner.trim() : undefined;
}

export function debugLog(tag) {
  if (/^[A-Z_]{1,64}$/.test(tag)) console.log(`[PERM_DEBUG][${tag}]`);
}

export function describeInputForLog(input) {
  const inputObject = input && typeof input === 'object' ? input : {};
  const questions = Array.isArray(inputObject.questions) ? inputObject.questions : [];
  const allowedPrompts = Array.isArray(inputObject.allowedPrompts) ? inputObject.allowedPrompts : [];
  const plan = typeof inputObject.plan === 'string' ? inputObject.plan : '';

  return {
    keyCount: Object.keys(inputObject).length,
    questionCount: questions.length,
    allowedPromptCount: allowedPrompts.length,
    planLength: plan.length,
  };
}

export function describeAnswersForLog(answers) {
  const answerObject = answers && typeof answers === 'object' ? answers : {};
  return { answerCount: Object.keys(answerObject).length };
}

export function describeContentForLog(content) {
  return { byteLength: Buffer.byteLength(String(content ?? ''), 'utf8') };
}

// Strict-parse the host -> Node permission response. Only an explicit
// boolean `true` counts as allow; any other shape (string "true", numeric 1,
// missing field, malformed JSON) denies. Prevents a corrupted or partially
// written response file from being read as an accidental allow.
export function parsePermissionAllowResponse(content) {
  try {
    const responseData = JSON.parse(content);
    return responseData?.allow === true;
  } catch {
    return false;
  }
}

// ========== IPC directory and session config ==========
export const PERMISSION_DIR = process.env.CLAUDE_PERMISSION_DIR
  ? process.env.CLAUDE_PERMISSION_DIR
  : join(tmpdir(), 'claude-permission');

export const SESSION_ID = process.env.CLAUDE_SESSION_ID || 'default';

export const DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS = 300;
export const MIN_PERMISSION_DIALOG_TIMEOUT_SECONDS = 30;
export const MAX_PERMISSION_DIALOG_TIMEOUT_SECONDS = 3600;
// The host controls the absolute deadline. This buffer is only a leak-prevention fallback.
export const SAFETY_NET_BUFFER_SECONDS = 60;

const MIN_PERMISSION_REQUEST_SAFETY_NET_MS = (
  MIN_PERMISSION_DIALOG_TIMEOUT_SECONDS + SAFETY_NET_BUFFER_SECONDS
) * 1000;
const DEFAULT_PERMISSION_REQUEST_SAFETY_NET_MS = (
  DEFAULT_PERMISSION_DIALOG_TIMEOUT_SECONDS + SAFETY_NET_BUFFER_SECONDS
) * 1000;
const MAX_PERMISSION_REQUEST_SAFETY_NET_MS = (
  MAX_PERMISSION_DIALOG_TIMEOUT_SECONDS + SAFETY_NET_BUFFER_SECONDS
) * 1000;

export function resolvePermissionRequestSafetyNetMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) {
    return DEFAULT_PERMISSION_REQUEST_SAFETY_NET_MS;
  }
  return Math.max(
    MIN_PERMISSION_REQUEST_SAFETY_NET_MS,
    Math.min(MAX_PERMISSION_REQUEST_SAFETY_NET_MS, Math.trunc(parsed))
  );
}

// The webview owns the user-facing countdown; Node only needs a bounded leak-prevention fallback.
export const PERMISSION_REQUEST_SAFETY_NET_MS = resolvePermissionRequestSafetyNetMs(
  process.env.CLAUDE_PERMISSION_SAFETY_NET_MS
);

// Keep IPC names compatible with the installed host. The request identifier
// and any untrusted tool input are separate fields at every call site.
async function exchangeDialog(prefix, responsePrefix, requestId, input, explicitId) {
  const bridgeRequestId = resolveBridgeRequestId(explicitId);
  if (!bridgeRequestId || isRequestCancelled() || !/^[a-zA-Z0-9_-]{1,128}$/.test(SESSION_ID)) return null;
  const suffix = SESSION_ID + '-' + requestId + '.json';
  const requestFile = join(PERMISSION_DIR, prefix + suffix);
  const responseFile = join(PERMISSION_DIR, responsePrefix + suffix);
  const deadline = Date.now() + PERMISSION_REQUEST_SAFETY_NET_MS;
  const payload = {
    ...input, requestId, bridgeRequestId, cwd: process.cwd(), timestamp: new Date().toISOString(),
  };
  try {
    mkdirSync(PERMISSION_DIR, { recursive: true, mode: 0o700 });
    writeFileSync(requestFile, JSON.stringify(payload), { mode: 0o600, flag: 'wx' });
  } catch {
    debugLog('DIALOG_REQUEST_FAILED');
    return null;
  }
  try {
    while (!isRequestCancelled() && Date.now() < deadline) {
      // The host publishes before removing the request; a missing request alone means cancellation.
      const requested = existsSync(requestFile);
      if (existsSync(responseFile)) return readFileSync(responseFile, 'utf8');
      if (!requested) return null;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    return null;
  } catch {
    debugLog('DIALOG_RESPONSE_FAILED');
    return null;
  } finally {
    for (const file of [requestFile, responseFile]) {
      try {
        unlinkSync(file);
      } catch (error) {
        // The host normally removes the request while publishing the response.
        if (error.code !== 'ENOENT') debugLog('DIALOG_CLEANUP_FAILED');
      }
    }
  }
}

function decodeResponse(content) {
  try {
    const value = JSON.parse(content);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Partial or malformed responses cannot authorize a tool.
  }
  return null;
}

export async function requestAskUserQuestionAnswers(input, bridgeRequestId) {
  if (!Array.isArray(input?.questions) || !input.questions.length) return null;
  const content = await exchangeDialog('ask-user-question-', 'ask-user-question-response-', 'ask-' + randomUUID(),
    { toolName: 'AskUserQuestion', questions: input.questions }, bridgeRequestId);
  const answers = decodeResponse(content)?.answers;
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return null;
  const valid = Object.values(answers).every(value => typeof value === 'string'
    || (Array.isArray(value) && value.every(item => typeof item === 'string')));
  return valid ? answers : null;
}

export async function requestPlanApproval(input) {
  const plan = typeof input?.plan === 'string' ? input.plan.substring(0, 100000) : '';
  const rawPrompts = Array.isArray(input?.allowedPrompts) ? input.allowedPrompts : [];
  const allowedPrompts = rawPrompts
    .filter(p => p && typeof p.tool === 'string' && typeof p.prompt === 'string')
    .map(({ tool, prompt }) => ({ tool, prompt }));
  const content = await exchangeDialog('plan-approval-', 'plan-approval-response-', 'plan-' + randomUUID(),
    { toolName: 'ExitPlanMode', plan, allowedPrompts });
  const response = decodeResponse(content);
  const approved = response?.approved === true
    && ['default', 'acceptEdits', 'auto', 'bypassPermissions'].includes(response.targetMode);
  return {
    approved,
    targetMode: approved ? response.targetMode : 'default',
    message: typeof response?.message === 'string' ? response.message : undefined,
  };
}

export async function requestPermissionFromJava(toolName, input, bridgeRequestId) {
  if (!toolName || !input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { __bridgeRequestId: _ignored, ...inputs } = input;
  const content = await exchangeDialog('request-', 'response-', randomUUID(), { toolName, inputs }, bridgeRequestId);
  return parsePermissionAllowResponse(content);
}
