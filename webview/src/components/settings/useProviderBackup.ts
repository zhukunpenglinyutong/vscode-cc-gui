import { useCallback, useEffect, useRef, useState } from 'react';
import { sendBridgeEvent } from '../../utils/bridge';
import { isRecord } from '../../../../vscode-webview/pageState';

export type Engine = 'claude' | 'codex';
type Action = 'select' | 'choose' | 'default' | 'export' | 'import';
interface Request {
  requestId: string;
  engine: Engine;
  action: Action;
  database: boolean;
}

type Row = { name: string; status: 'new' | 'conflict' | 'duplicate' | 'invalid' };
interface Preview {
  request: Request;
  fileName: string;
  selection: string;
  rows: Row[];
}
type Outcome = { error: string }
  | { imported: number; skipped: number }
  | { exported: number; skipped: number; positions: string }
  | { preview: Preview };

const failures = new Set(['invalidFile', 'wrongEngine', 'tooLarge', 'empty', 'passwordRequired', 'untrusted',
  'wrongPassword', 'passwordShort', 'passwordMismatch', 'busy', 'liveDatabase', 'changed', 'exists', 'cancelled']);

function isRow(value: unknown): value is Row {
  return isRecord(value) && typeof value.name === 'string' && value.name.length <= 128
    && (value.status === 'new' || value.status === 'conflict' || value.status === 'duplicate' || value.status === 'invalid');
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

function outcome(data: Record<string, unknown>, request: Request): Outcome {
  const { status, imported, exported, skipped, skippedProviders, selection, fileName, rows } = data;
  const failed = { error: 'failed' };
  if (status !== 'success') return typeof status === 'string' && failures.has(status) ? { error: status } : failed;
  if (request.action === 'import') return count(imported) && count(skipped) ? { imported, skipped } : failed;
  if (request.action === 'export') {
    if (!count(exported) || !count(skipped) || !Array.isArray(skippedProviders) || !skippedProviders.every(count)) return failed;
    return { exported, skipped, positions: skippedProviders.map(n => '#' + n).join(', ') };
  }
  if (typeof selection !== 'string' || !selection || typeof fileName !== 'string'
    || !Array.isArray(rows) || !rows.length || rows.length > 2000 || !rows.every(isRow)) return failed;
  return { preview: { request, fileName, selection, rows } };
}

function eventName(request: Request) {
  if (request.action === 'choose') return 'open_file_chooser_for_codex_cc_switch';
  if (request.action === 'default') return 'preview_codex_cc_switch_import';
  return request.database ? 'save_imported_codex_providers' : 'provider_backup';
}

export function useProviderBackup(engine: Engine) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Outcome>();
  const pending = useRef<Request | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const active = useRef<Request | null>(null);
  const cancel = useCallback(() => {
    const { current } = active;
    active.current = pending.current = null;
    window.clearTimeout(timer.current);
    if (current) sendBridgeEvent('provider_backup', JSON.stringify({
      requestId: crypto.randomUUID(), action: 'cancel', engine: current.engine, target: current.requestId,
    }));
  }, []);

  const reset = useCallback(() => {
    cancel();
    setBusy(false);
    setResult(undefined);
  }, [cancel]);

  useEffect(() => {
    function receive({ data }: MessageEvent<unknown>) {
      const request = pending.current;
      if (!request || !isRecord(data) || data.type !== 'provider_backup_result'
        || data.requestId !== request.requestId || data.engine !== request.engine) return;
      const next = outcome(data, request);
      window.clearTimeout(timer.current);
      pending.current = null;
      if (!('preview' in next)) active.current = null;
      setBusy(false);
      setResult(next);
      if ('imported' in next) window.dispatchEvent(new Event('session-suppliers-refresh'));
    }
    window.addEventListener('message', receive);
    window.addEventListener('ccgui-binding', reset);
    return () => {
      cancel();
      window.removeEventListener('message', receive);
      window.removeEventListener('ccgui-binding', reset);
    };
  }, [cancel, reset]);

  function start(action: Action, preview?: Preview, indices?: number[]) {
    if (pending.current) return;
    const database = preview?.request.database ?? (action === 'choose' || action === 'default');
    const request = { engine, action, database, requestId: crypto.randomUUID() };
    active.current = pending.current = request;
    setBusy(true);
    setResult(undefined);
    timer.current = window.setTimeout(() => {
      cancel();
      setBusy(false);
      setResult({ error: 'timeout' });
    }, 180_000);
    if (!sendBridgeEvent(eventName(request), JSON.stringify({ ...request, selection: preview?.selection, indices }))) {
      cancel();
      setBusy(false);
      setResult({ error: 'failed' });
    }
  }

  return { busy, result, start, reset };
}
