import type { BridgeMessage } from '../types';
import { callWindowFunction } from '../handlers/helpers';
import type { ChatBinding } from './ChatSessions';
import type { CodexCall } from './CodexRuntime';
import { codexHistoryRows, nativeId, threadInProject } from './CodexHistoryRows';
import { isRecord } from './fileUndoPlan';
import { evidenceOwner } from './PageChannel';

type Data = Record<string, unknown>;

function key(value: unknown): value is string {
  return typeof value === 'string' && /^[^\s\x00-\x1f]{1,512}$/.test(value);
}

function target(data: unknown) {
  if (!isRecord(data) || !key(data.toolUseId) || !nativeId(data.agentId)) return;
  const { agentId, toolUseId, nativeTaskId, nativeTaskPreviousTurnId } = data;
  if (nativeTaskId != null && !key(nativeTaskId)) return;
  if (nativeTaskPreviousTurnId != null && !key(nativeTaskPreviousTurnId)) return;
  return { agentId, toolUseId, nativeTaskId, nativeTaskPreviousTurnId };
}

type Target = NonNullable<ReturnType<typeof target>>;
const failure = 'Could not read this Codex subagent. Reopen its history to retry.';

/** The native reader verifies the entire parent chain. A path, description
 * or id appearing in a tool result never authorizes a disk fallback. */
export class CodexSubagents {
  private readonly active = new WeakMap<ChatBinding, Set<string>>();

  constructor(private readonly call: CodexCall) {}

  async handle(message: BridgeMessage, binding: ChatBinding, payload: Data) {
    const { sessionId, requestId } = payload;
    if (payload.provider !== 'codex' || sessionId !== binding.sessionId || !nativeId(sessionId)) return false;
    const history = message.event === 'load_subagent_session';
    const item = history ? target(payload) : undefined;
    if (history && !item) return false;
    if (!history && (!key(requestId) || !Array.isArray(payload.agents) || payload.agents.length > 64)) return false;
    const pending = this.active.get(binding) ?? new Set<string>();
    this.active.set(binding, pending);
    const token = item ? JSON.stringify([item.toolUseId, item.nativeTaskId]) : 'statuses';
    const base = { provider: 'codex', sessionId, requestId };
    const publish = (value: Data) => {
      if (binding.page.view !== message.webview || !evidenceOwner(message.webview)) return;
      callWindowFunction(message.webview,
        history ? 'onSubagentHistoryLoaded' : 'onSubagentStatusesLoaded', { ...base, ...value });
    };
    if (pending.has(token)) {
      if (!history) publish({ success: false, statuses: [], code: 'busy' });
      return false;
    }
    pending.add(token);
    try {
      if (item) {
        const result = await this.read(binding, item, true);
        publish(result ?? { ...item, success: false, code: 'read_failed', error: failure });
        return !!result;
      }
      const batch: unknown[] = Array.isArray(payload.agents) ? payload.agents : [];
      const statuses: Data[] = [];
      for (let index = 0; index < batch.length; index += 4) {
        if (binding.page.view !== message.webview || !evidenceOwner(message.webview)) return false;
        const group = batch.slice(index, index + 4).map(target);
        const results = await Promise.all(group.map(agent => agent && this.read(binding, agent, false)));
        for (const result of results) if (result) statuses.push(result);
      }
      const success = statuses.length === batch.length;
      // Failed probes do not replace existing child state with an empty snapshot.
      publish({ success, statuses, ...(success ? {} : { code: 'read_failed', error: failure }) });
      return success;
    } finally {
      pending.delete(token);
    }
  }

  private async read(binding: ChatBinding, item: Target, history: boolean) {
    const { agentId, nativeTaskPreviousTurnId } = item;
    const threadId = binding.sessionId;
    const view = binding.page.view;
    if (agentId === threadId) return;
    try {
      const metadata = await this.call(binding, 'codex.readThread', { threadId: agentId,
        params: { includeTurns: false, excludeTurns: true } });
      if (binding.page.view !== view || !evidenceOwner(view) || !isRecord(metadata) || metadata.error
          || threadInProject(metadata.thread, binding.cwd)?.id !== agentId) return;
      const result = await this.call(binding, 'codex.readSubagent', {
        threadId, params: { agentId, includeHistory: history, nativeTaskPreviousTurnId },
      });
      if (!isRecord(result) || result.success !== true || result.agentId !== agentId
          || !nativeId(result.parentThreadId) || typeof result.completed !== 'boolean'
          || typeof result.status !== 'string' || !['running', 'completed', 'error'].includes(result.status)) return;
      const { completed, status, latestTurnId, latestTurnStatus } = result;
      return { ...item, success: true, completed, status,
        latestTurnId: key(latestTurnId) ? latestTurnId : undefined,
        latestTurnStatus: key(latestTurnStatus) ? latestTurnStatus : undefined,
        nativeTaskPreviousTurnId: result.nativeTaskPreviousTurnId === null ? null : nativeTaskPreviousTurnId,
        ...(history ? { messages: codexHistoryRows(result.messages, agentId, binding.cwd) } : {}) };
    } catch {
      // The caller reports the failed child without exposing native errors or erasing its previous transcript.
      return;
    }
  }
}
