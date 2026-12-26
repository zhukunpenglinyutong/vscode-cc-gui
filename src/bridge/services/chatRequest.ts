import { isRuntimeProvider, hasLocalHistorySupport, type RuntimeProviderId } from '../../cli/cliTools';
import { isRecord } from './fileUndoPlan';
import { isValidSessionId } from './historyEntrypoint';
import { isSend, type ChatBinding } from './ChatSessions';
import { guardWorkingDirectory } from '../pathUtils';
import { getDshSettings } from './DshSettingsStore';

export function requestObject(content: string): Record<string, unknown> | undefined {
  if (!content) return {};
  try {
    const data: unknown = JSON.parse(content);
    if (isRecord(data)) return data;
  } catch {
    // Malformed objects must not be treated as a plain user message.
  }
}

export function transitionTarget(content: string, load: boolean, fallback: RuntimeProviderId) {
  const data = load && !content.startsWith('{') ? { sessionId: content } : requestObject(content);
  if (!data) return;
  const provider = data.provider === undefined ? fallback : data.provider;
  if (typeof provider !== 'string' || !isRuntimeProvider(provider)) return;
  const token = data.transitionToken;
  if (token !== undefined && (typeof token !== 'string' || !token.trim() || token.length > 200)) return;
  const model = data.model;
  if (model !== undefined && (typeof model !== 'string' || !model.trim())) return;
  const sessionId = load ? data.sessionId ?? data.id : '';
  if (typeof sessionId !== 'string' || (load && (!isValidSessionId(sessionId) || !hasLocalHistorySupport(provider)))) return;
  return { provider, sessionId, token, model };
}

function methodFor(event: string, provider: RuntimeProviderId) {
  if (isSend(event)) return provider === 'claude' && event === 'send_message_with_attachments'
    ? 'claude.sendWithAttachments' : provider + '.send';
  if (event === 'heartbeat' || event === 'abort') return event;
  if (event === 'rewind_files' && provider === 'claude') return 'claude.rewindFiles';
  if (provider !== 'claude' && provider !== 'grok' && provider !== 'zcode') return;
  if (event === 'reset_runtime') return provider + '.resetRuntime';
  if (event === 'preconnect') return provider + '.preconnect';
  if (event === 'get_context_usage') return provider + '.getContextUsage';
}

export function validSend(data: Record<string, unknown>, multimodal: boolean) {
  const text = data.text ?? data.message;
  if (typeof text !== 'string' || (!multimodal && !text.trim())) return false;
  if (data.model !== undefined && typeof data.model !== 'string') return false;
  if (data.permissionMode !== undefined && typeof data.permissionMode !== 'string') return false;
  if (data.fileTags != null && (!Array.isArray(data.fileTags) || !data.fileTags.every((item: unknown) =>
    isRecord(item) && typeof item.displayPath === 'string' && typeof item.absolutePath === 'string'))) return false;
  if (data.agent != null && (!isRecord(data.agent) || typeof data.agent.name !== 'string'
    || (data.agent.prompt !== undefined && (typeof data.agent.prompt !== 'string'
      || data.agent.prompt.length > 100000 || data.agent.prompt.includes('\0'))))) return false;
  if (!multimodal) return data.attachments === undefined;
  return Array.isArray(data.attachments) && data.attachments.length > 0 && data.attachments.every((item: unknown) =>
    isRecord(item) && typeof item.fileName === 'string' && typeof item.mediaType === 'string'
    && typeof item.data === 'string' && item.data.length > 0);
}

/** No caller-selected cwd, bridge id, env, permission directory or cancellation targets. */
export function chatRequest(event: string, content: string, binding: ChatBinding) {
  const data = requestObject(content);
  if (!data) return;
  const provider = data.provider === undefined ? binding.provider : data.provider;
  if (typeof provider !== 'string' || !isRuntimeProvider(provider)) return;
  const method = methodFor(event, provider);
  if (!method) return;
  if (isSend(event) && !validSend(data, event === 'send_message_with_attachments')) return;
  const cwd = provider === 'grok' || provider === 'zcode'
    ? guardWorkingDirectory(binding.cwd, binding.workspace) ?? binding.cwd : binding.cwd;
  const params: Record<string, unknown> = { cwd, workspacePath: cwd, provider };
  if (event === 'abort' || event === 'heartbeat') return { method, params, provider };
  if (data.sessionId && data.sessionId !== binding.sessionId) return;
  if (data.threadId && data.threadId !== binding.sessionId) return;
  if (binding.sessionId) params.sessionId = params.threadId = binding.sessionId;
  for (const key of ['text', 'message', 'model', 'permissionMode', 'reasoningEffort', 'codexFastMode',
    'contextBarFile', 'userMessageId', 'requestId']) {
    if (typeof data[key] === 'string') params[key] = data[key];
  }
  if (isSend(event)) {
    if (data.clientMessageId !== undefined) {
      if (typeof data.clientMessageId !== 'string' || !data.clientMessageId.trim() || data.clientMessageId.length > 200) return;
      params.clientMessageId = data.clientMessageId;
    }
    if (provider === 'claude' && data.claudeUltracode !== undefined) {
      if (typeof data.claudeUltracode !== 'boolean') return;
      params.ultracode = data.claudeUltracode;
    }
    if (provider === 'codex' && data.codexSettings !== undefined) {
      if (!isRecord(data.codexSettings)) return;
      params.skills = data.codexSettings.skills;
    }
    params.text ??= params.message;
    params.message = params.text;
    if (typeof data.streaming === 'boolean') params.streaming = data.streaming;
    if (isRecord(data.agent)) {
      const { id, name, prompt } = data.agent;
      params.agent = { name, ...(typeof id === 'string' && { id }), ...(typeof prompt === 'string' && { prompt }) };
    }
    for (const key of ['attachments', 'fileTags']) if (data[key]) params[key] = data[key];
    if (provider === 'gemini' && data.geminiSandbox !== undefined) params.geminiSandbox = data.geminiSandbox;
    if (provider === 'omp' && data.ompApprovalMode !== undefined) params.ompApprovalMode = data.ompApprovalMode;
    if (provider === 'dsh') {
      if (data.dshPreset !== undefined) params.dshPreset = data.dshPreset;
      const dsh = getDshSettings();
      Object.assign(params, { dshBin: dsh.bin, dshHost: dsh.host, dshPort: dsh.port, dshAutoStart: dsh.autoStart });
    }
  }
  if (provider === binding.provider && binding.model) params.model ||= binding.model;
  return { method, params, provider };
}
