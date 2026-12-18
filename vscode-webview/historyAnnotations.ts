import type { HistoryData } from '../webview/src/types';
import { isRecord } from './pageState';

export function listEvidence(history: HistoryData | null, id: string) {
  return history?.listId ?? history?.sessions?.find(s => s.sessionId === id)?.listId;
}

/** The value arrives before the matching transport receipt. Ignore unsolicited
 * proposals, stale pages and responses to previous clicks on the same row. */
export async function regenerateTitle(sessionId: string, listId?: string) {
  const requestId = crypto.randomUUID();
  const payload = JSON.stringify({ provider:'claude', requestId, sessionId, listId });
  let title: string | undefined;
  const receive = (event: Event) => {
    const data: unknown = event instanceof CustomEvent ? event.detail : undefined;
    if (isRecord(data) && data.requestId === requestId && data.sessionId === sessionId
      && typeof data.title === 'string' && data.title.trim()) title = data.title;
  };
  window.addEventListener('ccgui-history-title', receive);
  try {
    if (await window.__ccguiRequest?.('regenerate_session_title:' + payload).catch(() => false)) return title;
  } finally {
    window.removeEventListener('ccgui-history-title', receive);
  }
}
