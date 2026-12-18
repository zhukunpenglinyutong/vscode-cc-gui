import { useCallback, useEffect, useRef, useState } from 'react';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { isRecord } from './pageState';

export type Tab = 'agents' | 'mcp' | 'skills' | 'prompts';
export interface Row {
  id: string;
  name: string;
  body?: string;
  enabled?: boolean;
  toggleable?: boolean;
  editable?: boolean;
  removable?: boolean;
}

function valid(rows: unknown): rows is Row[] {
  return Array.isArray(rows) && rows.every((row: unknown) => isRecord(row)
    && typeof row.id === 'string' && typeof row.name === 'string'
    && (row.body === undefined || typeof row.body === 'string')
    && ['enabled', 'toggleable', 'editable', 'removable'].every(k =>
      row[k] === undefined || typeof row[k] === 'boolean'));
}

function send(action: string, attrs: object) {
  const requestId = crypto.randomUUID();
  const ok = sendBridgeEvent('ecosystem_settings', JSON.stringify({ ...attrs, action, requestId }));
  return ok ? requestId : undefined;
}

export function useEcosystem(tab: Tab, engine: string, scope: string, enabled = true) {
  const [rows, setRows] = useState<Row[]>([]);
  const [market, setMarket] = useState<Row[]>([]);
  const [draft, setDraft] = useState<{ id?: string; name: string; body: string }>();
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState('');
  const pending = useRef<{ id: string; timer: number; action: string } | undefined>(undefined);
  const cancel = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = undefined;
    window.clearTimeout(p.timer);
    send('cancel', { target: p.id });
  }, []);

  const run = useCallback((action: string, fields: object = {}) => {
    if (pending.current) return;
    const id = send(action, { ...fields, tab, engine, scope });
    if (!id) { setError('failed'); return; }
    setBusy(true);
    setError('');
    const timer = window.setTimeout(() => {
      cancel();
      setBusy(false);
      setVersion('');
      setError('timeout');
    }, 30000);
    pending.current = { id, timer, action };
  }, [tab, engine, scope, cancel]);

  useEffect(() => {
    if (!enabled) return;
    const receive = ({ data }: MessageEvent<unknown>) => {
      const p = pending.current;
      if (!p || !isRecord(data) || data.type !== 'ecosystem_settings_result' || data.requestId !== p.id) return;
      pending.current = undefined;
      window.clearTimeout(p.timer);
      setBusy(false);
      if (data.success !== true) {
        if (data.error === 'conflict' || data.error === 'failed') setVersion('');
        setError(typeof data.error === 'string' ? data.error : 'failed');
      } else if (p.action === 'market' && valid(data.market)) {
        setMarket(data.market);
      } else if (typeof data.version === 'string' && valid(data.rows)) {
        setRows(data.rows);
        setOnline(data.online === true);
        setVersion(data.version);
        setDraft(undefined);
      } else setError('failed');
    };
    window.addEventListener('message', receive);
    run('list');
    return () => {
      window.removeEventListener('message', receive);
      cancel();
    };
  }, [run, cancel, enabled]);

  return {
    rows, online, market, setMarket, draft, setDraft, busy, error, setError, version,
    request: (action: string, fields: object = {}) => run(action, { ...fields, version })
  };
}
