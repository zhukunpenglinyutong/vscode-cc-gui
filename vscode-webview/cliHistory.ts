import { isRecord } from './pageState';

interface PendingList {
  provider: string;
  requestId: string;
  binding?: number;
}

let pending: PendingList | undefined;

export function hasCliHistory(provider: string) {
  return !!window.__ccguiPageState && Object.hasOwn(window.__ccguiCliModes ?? {}, provider);
}

/** The host posts history_data before settling the request. A receipt without
 * data (including the transport timeout) never proves the history is empty. */
export function loadCliHistory(provider: string) {
  const requestId = crypto.randomUUID();
  const job = { provider, requestId, binding: window.__ccguiBinding };
  pending = job;
  window.setHistoryData?.(null);
  const finish = () => {
    if (pending !== job || job.binding !== window.__ccguiBinding) return;
    window.setHistoryData?.({ provider, cliRequestId: requestId, success: false });
  };
  const receipt = window.__ccguiRequest?.('load_history_data:' + JSON.stringify({ provider, requestId }));
  if (receipt) void receipt.then(finish, finish);
  else finish();
  return () => { if (pending === job) pending = undefined; };
}

export function acceptCliHistory(data: unknown) {
  if (!isRecord(data) || !pending || pending.binding !== window.__ccguiBinding
    || data.provider !== pending.provider || data.cliRequestId !== pending.requestId
    || typeof data.success !== 'boolean' || (data.error !== undefined && typeof data.error !== 'string')) return false;
  if (data.success && (!Array.isArray(data.sessions) || data.sessions.some(row => !isRecord(row)
    || row.provider !== data.provider || typeof row.sessionId !== 'string' || !row.sessionId
    || typeof row.title !== 'string'))) return false;
  pending = undefined;
  return true;
}
