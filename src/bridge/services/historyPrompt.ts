function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The host index and React's visible turn window must have identical boundaries. */
export function isHumanUserMessage(message: { type?: unknown; raw?: unknown; content?: unknown; steered?: unknown;
  steerId?: unknown; steerDeferred?: unknown; steerPending?: unknown; steerUnconfirmed?: unknown }) {
  if (message.type !== 'user') return false;
  const raw = record(message.raw) ? message.raw : {};
  if (!message.steerDeferred && raw.steered !== false && (message.steered || raw.steered === true
      || message.steerId || raw.steerId || message.steerPending || message.steerUnconfirmed)) return false;
  if (raw.isCompactSummary || raw.isMeta || raw.toolUseResult) return false;
  const content = raw.content ?? (record(raw.message) ? raw.message.content : undefined);
  if (!Array.isArray(content)) return message.content !== '[tool_result]';
  return content.some(block => record(block) && (block.type === 'text' || block.type === 'image' || block.type === 'attachment'));
}
