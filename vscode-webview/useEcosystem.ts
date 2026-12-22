import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { isRecord } from './pageState';
import type { CodexNativeCatalogState } from '../webview/src/hooks/useCodexNativeCatalog';

export type Tab = 'agents' | 'mcp' | 'skills' | 'prompts';
export interface Row {
  id: string;
  name: string;
  body?: string;
  skillPath?: string;
  nativeName?: string;
  enabled?: boolean;
  toggleable?: boolean;
  editable?: boolean;
  removable?: boolean;
}

function valid(rows: unknown): rows is Row[] {
  return Array.isArray(rows) && rows.every((row: unknown) => isRecord(row)
    && typeof row.id === 'string' && typeof row.name === 'string'
    && (row.skillPath === undefined || (typeof row.skillPath === 'string' && row.skillPath.length > 0))
    && (row.body === undefined || typeof row.body === 'string')
    && ['enabled', 'toggleable', 'editable', 'removable'].every(k =>
      row[k] === undefined || typeof row[k] === 'boolean'));
}

function send(action: string, attrs: object) {
  const requestId = crypto.randomUUID();
  const ok = sendBridgeEvent('ecosystem_settings', JSON.stringify({ ...attrs, action, requestId }));
  return ok ? requestId : undefined;
}

// Only an authorized declaration has a versioned ID for edits. Skills supplied
// by the running CLI alone, including system skills, are always read-only.
function skillRows(rows: Row[], catalog: CodexNativeCatalogState, scope: string) {
  const byPath = new Map(rows.map(row => [row.skillPath ?? row.id, row]));
  for (const skill of catalog.skills) {
    const { path, name } = skill;
    if (typeof path !== 'string' || typeof name !== 'string' || !path || !name) continue;
    const local = byPath.get(path);
    if (local) byPath.set(path, { ...local, nativeName: name });
    else if ((skill.scope === 'repo') === (scope === 'project')) {
      byPath.set(path, { id: 'native:' + path, skillPath: path, name, enabled: skill.enabled !== false,
        editable: false, toggleable: false, removable: false });
    }
  }
  return Array.from(byPath.values());
}

interface Request {
  id: string;
  timer: number;
  action: string;
  skillPath?: string;
  manual?: { nativeId?: string };
}

export function useEcosystem(tab: Tab, engine: string, scope: string, enabled = true,
  native?: CodexNativeCatalogState) {
  const refresh = native?.refresh;
  const change = native?.applySkillChange;
  const [completed, setCompleted] = useState<Request['manual']>();
  const [rows, setRows] = useState<Row[]>([]);
  const [market, setMarket] = useState<Row[]>([]);
  const [draft, setDraft] = useState<{ id?: string; name: string; body: string }>();
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState('');
  const pending = useRef<Request | undefined>(undefined);
  const cancel = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = undefined;
    window.clearTimeout(p.timer);
    send('cancel', { target: p.id });
  }, []);

  const run = useCallback((action: string, fields?: object, skillPath?: string) => {
    if (pending.current) return;
    setCompleted(undefined);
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
    const manual = fields && action === 'list' && tab === 'skills' ? { nativeId: refresh?.() } : undefined;
    pending.current = { id, timer, action, manual, skillPath };
  }, [tab, engine, scope, cancel, refresh]);

  const resetWorkspace = useEffectEvent(() => {
    cancel();
    setCompleted(undefined);
    setRows([]);
    setVersion('');
    setBusy(false);
    if (draft) setError('conflict');
    else run('list');
  });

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
      } else if (typeof data.version === 'string' && data.version && valid(data.rows)) {
        setRows(data.rows);
        setOnline(data.online === true);
        setVersion(data.version);
        setDraft(undefined);
        setCompleted(p.manual);
        if (refresh && p.action !== 'list') {
          const changed = data.rows.find(row => row.skillPath === p.skillPath);
          if (p.skillPath && p.action === 'delete' && !changed) change?.(p.skillPath);
          if (p.skillPath && p.action === 'toggle' && typeof changed?.enabled === 'boolean') {
            change?.(p.skillPath, changed.enabled);
          }
          refresh();
        }
      } else setError('failed');
    };
    if (tab === 'skills') window.addEventListener('ccgui-binding', resetWorkspace);
    window.addEventListener('message', receive);
    run('list');
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('ccgui-binding', resetWorkspace);
      cancel();
    };
  }, [run, cancel, enabled, refresh, change, tab]);

  const loading = busy || !!native?.loading;
  const failure = error || (native?.error ? 'native' : '');
  return {
    rows: native ? skillRows(rows, native, scope) : rows, online, market, setMarket, draft, setDraft,
    busy: loading, error: failure, setError, version,
    refreshed: !loading && !failure && completed
      && (!native || (!!completed.nativeId && completed.nativeId === native.skillRequestId)),
    request: (action: string, fields: object = {}) => {
      const target = isRecord(fields) && rows.find(row => row.id === fields.id);
      run(action, { ...fields, version }, target ? target.skillPath : undefined);
    },
  };
}
