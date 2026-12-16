import { useEffect } from 'react';
import { sendBridgeEvent } from '../utils/bridge';

export function usePageStatus(sessionId: string | null, loading: boolean, title: string): void {
  useEffect(() => {
    if (window.__CCGUI_DRAFT_CACHE_KEY__) {
      sendBridgeEvent('sync_loading_state', JSON.stringify({ loading, sessionId }));
    }
  }, [loading, sessionId]);

  useEffect(() => {
    if (window.__CCGUI_DRAFT_CACHE_KEY__ && sessionId && title.trim()) {
      sendBridgeEvent('sync_completion_title', JSON.stringify({ title, sessionId }));
    }
  }, [title, sessionId]);
}
