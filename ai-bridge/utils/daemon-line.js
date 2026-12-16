/**
 * Fire-and-forget work (e.g. session title generation) can still emit daemon
 * events after the turn ends. Keep these structured, separate from chat lines.
 * @param {string} line
 * @returns {object|null}
 */
export function parseDaemonEventJsonLine(line) {
  const trimmed = typeof line === 'string' ? line.trim() : '';
  if (!trimmed.startsWith('{')) return null;
  try {
    const event = JSON.parse(trimmed);
    return event?.type === 'daemon' && typeof event.event === 'string' && event.event.trim()
      ? event
      : null;
  } catch {
    // Chat content and partial JSON must stay on the request's ordinary line path.
    return null;
  }
}
