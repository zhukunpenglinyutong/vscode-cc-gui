import { useCallback, useEffect, useEffectEvent, useRef, useState } from 'react';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { isRecord } from './pageState';
import type { CodexNativeCatalogState } from '../webview/src/hooks/useCodexNativeCatalog';

export type Tab = 'agents' | 'mcp' | 'skills' | 'prompts';
export type Scope = 'global' | 'project';
export interface Row {
  scope?: Scope;
  description?: string;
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
    && typeof row.id === 'string' && !!row.id && typeof row.name === 'string' && !!row.name
    && (row.description === undefined || typeof row.description === 'string')
    && (row.nativeName === undefined || typeof row.nativeName === 'string')
    && (row.skillPath === undefined || (typeof row.skillPath === 'string' && row.skillPath.length > 0))
    && (row.body === undefined || typeof row.body === 'string')
    && ['enabled', 'toggleable', 'editable', 'removable'].every(k =>
      row[k] === undefined || typeof row[k] === 'boolean'));
}

function scopeResult(data: unknown, scope: Scope) {
  if (!isRecord(data)) return;
  if (typeof data.error === 'string' && data.error) return { error: data.error, version: '', rows: [] };
  if (typeof data.version !== 'string' || !data.version || !valid(data.rows)) return;
  return { error: '', version: data.version, rows: data.rows.map(row => ({ ...row, scope })) };
}

function readCatalog(data: Record<string, unknown>, combined: boolean, scope: Scope, tab: Tab) {
  const primary = scopeResult(data, scope);
  const project = combined ? scopeResult(data.project, 'project') : undefined;
  if (!primary || (combined && !project)) return;
  const rows = [...primary.rows, ...(project?.rows ?? [])];
  if ((tab === 'skills' || tab === 'mcp') && rows.some(row => typeof row.enabled !== 'boolean')) return;
  return {
    rows,
    version: primary.version, projectVersion: project?.version ?? '',
    error: primary.error || project?.error || '',
  };
}

function send(action: string, attrs: object) {
  const requestId = crypto.randomUUID();
  const ok = sendBridgeEvent('ecosystem_settings', JSON.stringify({ ...attrs, action, requestId }));
  return ok ? requestId : undefined;
}

// Only an authorized declaration has a versioned ID for edits. Skills supplied
// by the running CLI alone, including system skills, are always read-only.
function skillRows(rows: Row[], catalog: CodexNativeCatalogState) {
  const byPath = new Map(rows.map(row => [row.skillPath ?? row.scope + ':' + row.id, row]));
  for (const skill of catalog.skills) {
    const { path, name } = skill;
    if (typeof path !== 'string' || typeof name !== 'string' || !path || !name) continue;
    const local = byPath.get(path);
    const description = typeof skill.description === 'string' ? skill.description : undefined;
    if (local) byPath.set(path, { ...local, nativeName: name, description });
    else {
      byPath.set(path, { id: 'native:' + path, skillPath: path, name, description, enabled: skill.enabled !== false,
        scope: skill.scope === 'repo' ? 'project' : 'global',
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

export function useEcosystem(tab: Tab, engine: string, scope: Scope, enabled = true,
  native?: CodexNativeCatalogState) {
  const combined = tab === 'skills' || (tab === 'mcp' && engine === 'claude');
  const refresh = native?.refresh;
  const change = native?.applySkillChange;
  const [completed, setCompleted] = useState<Request['manual']>();
  const [rows, setRows] = useState<Row[]>([]);
  const [market, setMarket] = useState<Row[]>([]);
  const [draft, setDraft] = useState<{ id?: string; name: string; body: string; scope?: Scope }>();
  const [online, setOnline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [version, setVersion] = useState('');
  const [projectVersion, setProjectVersion] = useState('');
  const invalidate = useCallback(() => {
    setVersion('');
    setProjectVersion('');
  }, []);
  const pending = useRef<Request | undefined>(undefined);
  const cancel = useCallback(() => {
    const p = pending.current;
    if (!p) return;
    pending.current = undefined;
    window.clearTimeout(p.timer);
    send('cancel', { target: p.id });
  }, []);

  const run = useCallback((action: string, fields?: object, skillPath?: string, targetScope = scope) => {
    if (pending.current) return;
    setCompleted(undefined);
    const id = send(action, { ...fields, tab, engine, scope: targetScope, includeProject: combined });
    if (!id) { setError('failed'); return; }
    setBusy(true);
    setError('');
    const timer = window.setTimeout(() => {
      cancel();
      setBusy(false);
      invalidate();
      setError('timeout');
    }, 30000);
    const manual = fields && action === 'list' && tab === 'skills' ? { nativeId: refresh?.() } : undefined;
    pending.current = { id, timer, action, manual, skillPath };
  }, [tab, engine, scope, cancel, refresh, combined, invalidate]);

  const resetWorkspace = useEffectEvent(() => {
    cancel();
    setCompleted(undefined);
    setRows([]);
    invalidate();
    setMarket([]);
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
        if (p.action === 'list' || data.error === 'conflict' || data.error === 'failed') invalidate();
        setError(typeof data.error === 'string' ? data.error : 'failed');
      } else if (p.action === 'market' && valid(data.market)) {
        setMarket(data.market);
      } else {
        const result = readCatalog(data, combined, scope, tab);
        if (!result) { invalidate(); setError('failed'); return; }
        setRows(result.rows);
        setOnline(data.online === true);
        setVersion(result.version);
        setProjectVersion(result.projectVersion);
        setError(result.error);
        setDraft(undefined);
        setCompleted(p.manual);
        if (refresh && p.action !== 'list' && tab === 'mcp') refresh();
        if (refresh && p.action !== 'list' && tab === 'skills') {
          const changed = result.rows.find(row => row.skillPath === p.skillPath);
          if (p.skillPath && p.action === 'delete' && !changed) change?.(p.skillPath);
          if (p.skillPath && p.action === 'toggle' && typeof changed?.enabled === 'boolean') {
            change?.(p.skillPath, changed.enabled);
          }
          refresh();
        }
      }
    };
    if (tab === 'skills' || tab === 'mcp') window.addEventListener('ccgui-binding', resetWorkspace);
    window.addEventListener('message', receive);
    run('list');
    return () => {
      window.removeEventListener('message', receive);
      window.removeEventListener('ccgui-binding', resetWorkspace);
      cancel();
    };
  }, [run, cancel, enabled, refresh, change, tab, combined, scope, invalidate]);

  const loading = busy || (tab === 'skills' && !!native?.loading);
  const failure = error || (tab === 'skills' && native?.error ? 'native' : '');
  const versionFor = (target: Scope = scope) => target === 'project' && combined ? projectVersion : version;
  return {
    rows: tab === 'skills' && native ? skillRows(rows, native) : rows, versionFor, online, market, setMarket, draft, setDraft,
    busy: loading, error: failure, setError, version, combined,
    refreshed: !loading && !failure && completed
      && (!native || (!!completed.nativeId && completed.nativeId === native.skillRequestId)),
    request: (action: string, fields: object = {}, targetScope = scope) => {
      const target = isRecord(fields) && rows.find(row => row.scope === targetScope && row.id === fields.id);
      run(action, { ...fields, version: versionFor(targetScope) }, target ? target.skillPath : undefined, targetScope);
    },
  };
}
