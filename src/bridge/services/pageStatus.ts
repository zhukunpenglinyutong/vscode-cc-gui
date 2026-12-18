import type { ChatBinding } from './ChatSessions';
import { isRecord } from './fileUndoPlan';

export function applyPageStatus(binding: ChatBinding, event: string, content: string) {
  let data: unknown;
  try { data = JSON.parse(content); } catch { return false; }
  if (!isRecord(data) || (data.sessionId ?? '') !== binding.sessionId) return false;
  if (event === 'sync_loading_state') {
    if (typeof data.loading !== 'boolean') return false;
    binding.status = data.loading ? 'Running' : 'Idle';
    return true;
  }
  if (!binding.sessionId) return false;
  if (event === 'sync_completion_title') {
    if (typeof data.title !== 'string' || !data.title.trim()) return false;
    const title = data.title.trim();
    if (binding.titleSource) return binding.title === title;
    if (binding.title !== title) {
      binding.title = title;
      binding.page.setTitle?.(title);
    }
    return true;
  }
  if (event === 'history_dom_committed') {
    binding.history = 'committed';
    return true;
  }
  if (event === 'history_render_complete' && binding.history === 'committed') {
    binding.history = 'rendered';
    return true;
  }
  return false;
}
