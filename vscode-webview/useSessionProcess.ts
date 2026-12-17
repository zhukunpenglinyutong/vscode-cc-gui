import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NodeProcessInfo, NodeProcessSnapshot } from '../webview/src/utils/nodeProcessCapabilities';
import { isRecord } from './pageState';

function snapshotOf(row: unknown): NodeProcessSnapshot | undefined {
  const snapshotAt = Date.now();
  const processes: NodeProcessInfo[] = [];
  if (row !== null) {
    if (!isRecord(row) || typeof row.id !== 'string' || !row.id
      || typeof row.pid !== 'number' || !Number.isSafeInteger(row.pid) || row.pid < 1
      || typeof row.startedAt !== 'number' || !Number.isSafeInteger(row.startedAt) || row.startedAt < 1
      || typeof row.activeRequestCount !== 'number' || !Number.isSafeInteger(row.activeRequestCount) || row.activeRequestCount < 0
      || (row.provider !== 'claude' && row.provider !== 'codex')) return;
    const { id, pid, provider, startedAt, activeRequestCount } = row;
    processes.push({ id, pid, provider, kind: 'DAEMON', startedAt, uptimeMs: Math.max(0, snapshotAt - startedAt),
      activeRequestCount, alive: true, orphan: false });
  }
  return { snapshotAt, processes, totals: { all: processes.length, daemon: processes.length, channel: 0, orphan: 0 } };
}

export function useSessionProcess(onToast: (message: string) => void) {
  const { t } = useTranslation();
  const [snapshot, setSnapshot] = useState<NodeProcessSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<number>();
  const reading = useRef('');
  const timeout = useRef<number | undefined>(undefined);
  const writing = useRef('');
  const failed = useCallback(() => onToast(t('chatPreferences.retry')), [onToast, t]);
  const refresh = useCallback(() => {
    if (!window.__ccguiRequest || writing.current) return;
    const requestId = crypto.randomUUID();
    window.clearTimeout(timeout.current);
    reading.current = requestId;
    setLoading(true);
    const reject = () => {
      if (reading.current !== requestId) return;
      reading.current = '';
      window.clearTimeout(timeout.current);
      setLoading(false);
      failed();
    };
    timeout.current = window.setTimeout(reject, 10000);
    void window.__ccguiRequest('chat_process:' + JSON.stringify({ requestId, action: 'list' }))
      .then(ok => { if (!ok) reject(); }, reject);
  }, [failed]);

  useEffect(() => {
    if (!window.__ccguiPageState) return;
    const receive = ({ data }: MessageEvent<unknown>) => {
      if (!reading.current || !isRecord(data) || data.type !== 'chat_process_snapshot' || data.requestId !== reading.current) return;
      const next = snapshotOf(data.process);
      if (!next) return;
      reading.current = '';
      window.clearTimeout(timeout.current);
      setSnapshot(next);
      setLoading(false);
    };
    const reset = () => {
      writing.current = '';
      setPending(undefined);
      setSnapshot(null);
      refresh();
    };
    window.addEventListener('ccgui-turn', refresh);
    window.addEventListener('ccgui-binding', reset);
    window.addEventListener('message', receive);
    refresh();
    return () => {
      window.clearTimeout(timeout.current);
      window.removeEventListener('ccgui-turn', refresh);
      window.removeEventListener('ccgui-binding', reset);
      reading.current = '';
      writing.current = '';
      window.removeEventListener('message', receive);
    };
  }, [refresh]);

  async function stop(proc: NodeProcessInfo, action: 'kill' | 'restart') {
    if (writing.current) return;
    if (reading.current || snapshot?.processes[0]?.id !== proc.id) {
      failed();
      return;
    }
    writing.current = proc.id;
    setPending(proc.pid);
    const ok = await window.__ccguiRequest?.('chat_process:' + JSON.stringify({
      action, id: proc.id, pid: proc.pid,
    })).catch(() => false);
    if (writing.current !== proc.id) return;
    writing.current = '';
    setPending(undefined);
    if (ok) onToast(t(action === 'restart' ? 'config.nodeProcesses.restartSuccess' : 'config.nodeProcesses.killSuccess'));
    else failed();
    refresh();
  }
  return { snapshot, refresh, loading, stop, pending };
}
export type SessionProcess = ReturnType<typeof useSessionProcess>;
