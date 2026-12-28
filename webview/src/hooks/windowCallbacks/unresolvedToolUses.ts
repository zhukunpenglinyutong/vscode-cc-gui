import type { ClaudeMessage } from '../../types';
import { isToolReceipt, parseRawMessage, toolBlocks } from '../../utils/rawMessage';
import { findLatestConversationTurnStart, isCompactionRow } from '../../utils/turnScope';
import { isRecord } from '../../../../vscode-webview/pageState';

/** Without a prompt boundary, only the last group and its adjacent receipts are identifiable. */
function partialGroupStart(messages: readonly ClaudeMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index--) {
    const row = messages[index];
    if (row.type !== 'assistant') continue;
    const blocks = toolBlocks(parseRawMessage(row.raw));
    if (blocks.some(block => isRecord(block) && block.type === 'tool_use'
        && typeof block.id === 'string' && block.id)) return index;
  }
  return messages.length;
}

/**
 * Traverse in transcript order. A late receipt can settle an earlier call,
 * but an orphan receipt from a preceding page cannot settle a later one.
 * A live call also protects its ID from a global denial on history prepend.
 */
export function findUnresolvedToolUseIds(
  messages: readonly ClaudeMessage[],
  scope: 'lastTurn' | 'all' | 'previousTurns',
  deniedIds: ReadonlySet<string> | undefined,
): string[] {
  const prompt = scope === 'all' ? -1 : findLatestConversationTurnStart(messages);
  const partial = scope === 'lastTurn' && prompt < 0 && !messages.some(isCompactionRow);
  const start = partial ? partialGroupStart(messages) : scope === 'lastTurn' ? prompt + 1 : 0;
  const limit = scope === 'previousTurns' ? Math.max(0, prompt) : messages.length;
  const missing = new Set<string>();
  for (let index = start; index < messages.length; index++) {
    const row = messages[index];
    if (partial && index > start && row.type !== 'user') break;
    for (const block of toolBlocks(parseRawMessage(row.raw))) {
      if (!isRecord(block)) continue;
      if (isToolReceipt(block) && block.tool_use_id) {
        missing.delete(block.tool_use_id);
      } else if (block.type === 'tool_use' && typeof block.id === 'string' && block.id) {
        if (index >= limit) missing.delete(block.id);
        else if (row.type === 'assistant' && block.name !== 'codex_user_input' && !deniedIds?.has(block.id)) {
          missing.add(block.id);
        }
      }
    }
  }
  return [...missing];
}
