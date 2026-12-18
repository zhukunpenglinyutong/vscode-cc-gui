import { useCallback, useEffect, useRef, useState } from 'react';
import type { Engine } from '../webview/src/components/settings/useProviderBackup';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { SPECIAL_PROVIDER_IDS, isSpecialProviderId } from '../webview/src/types/provider';
import { isRecord } from './pageState';

export interface Details {
  name: string;
  remark: string | null;
  endpoint: string;
  model: string;
  auth: 'key' | 'token';
}

const issues = ['externalAuth', 'extraSettings', 'invalidEndpoint', 'invalidProfile', 'invalidRoute', 'launchSettings'] as const;

interface Row {
  id: string;
  name: string;
  active: boolean;
  native?: true;
  details?: Details;
  canSwitch?: boolean;
  issue?: typeof issues[number];
}

type Command = { action: 'read' }
  | { action: 'sort'; ids: string[] }
  | { action: 'delete' | 'switch' | 'revoke'; id: string }
  | { action: 'add' | 'update'; details: Details; id?: string; rotate: boolean };

function validRow(value: unknown, engine: Engine): value is Row {
  if (!isRecord(value) || typeof value.id !== 'string' || !value.id || typeof value.name !== 'string'
    || typeof value.active !== 'boolean' || (value.native !== undefined && value.native !== true)) return false;
  const { details, issue, canSwitch } = value;
  if (value.native) {
    return details === undefined && issue === undefined && canSwitch === undefined && (engine === 'codex'
      ? value.id === SPECIAL_PROVIDER_IDS.CODEX_CLI_LOGIN
      : value.id === SPECIAL_PROVIDER_IDS.CLI_LOGIN || value.id === SPECIAL_PROVIDER_IDS.LOCAL_SETTINGS);
  }
  if (isSpecialProviderId(value.id)) return false;
  if (canSwitch !== undefined && typeof canSwitch !== 'boolean') return false;
  if (issue !== undefined && (details !== undefined || !issues.some(reason => reason === issue))) return false;
  if (canSwitch && !details) return false;
  return details === undefined || isRecord(details) && ['name', 'model', 'endpoint'].every(
    key => typeof details[key] === 'string') && (details.remark === null || typeof details.remark === 'string')
    && (details.auth === 'key' || details.auth === 'token');
}

interface Draft {
  details: Details;
  id?: string;
  rotate: boolean;
  revision: string;
}

export function useProviderSettings(engine: Engine) {
  const [rows, setRows] = useState<Row[]>([]);
  const [draft, setDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState('');
  const pending = useRef<{ requestId: string; action: Command['action']; timer: number } | null>(null);
  const cancel = useCallback(() => {
    const current = pending.current;
    if (!current) return;
    pending.current = null;
    window.clearTimeout(current.timer);
    sendBridgeEvent('provider_settings', JSON.stringify({
      engine, requestId: crypto.randomUUID(), action: 'cancel', target: current.requestId,
    }));
  }, [engine]);

  const send = useCallback((command: Command, version?: string) => {
    if (pending.current) return;
    const requestId = crypto.randomUUID();
    const timer = window.setTimeout(() => {
      cancel();
      setBusy(false);
      setRevision('');
      setError('timeout');
      if (command.action !== 'read') send({ action: 'read' });
    }, 95_000);
    pending.current = { requestId, action: command.action, timer };
    setBusy(true);
    setError('');
    if (!sendBridgeEvent('provider_settings', JSON.stringify({ ...command, requestId, engine, revision: version }))) {
      cancel();
      setBusy(false);
      setError('failed');
    }
  }, [cancel, engine]);

  useEffect(() => {
    function receive({ data }: MessageEvent<unknown>) {
      const current = pending.current;
      if (!current || !isRecord(data) || data.type !== 'provider_settings_result'
        || current.requestId !== data.requestId || engine !== data.engine) return;
      window.clearTimeout(current.timer);
      pending.current = null;
      setBusy(false);
      if (data.status !== 'success' || typeof data.revision !== 'string'
        || !Array.isArray(data.rows) || !data.rows.every((row: unknown) => validRow(row, engine))) {
        const reason = typeof data.status === 'string' ? data.status : 'failed';
        setRevision(previous => reason !== 'success' && data.revision === previous ? previous : '');
        // The shared drag hook retains a provisional order until its input changes.
        if (current.action === 'sort') setRows(rows => [...rows]);
        setError(reason);
        return;
      }
      setRevision(data.revision);
      setRows(data.rows);
      if (current.action !== 'read') {
        setDraft(undefined);
        window.dispatchEvent(new CustomEvent('session-suppliers-refresh', { detail: 'global-provider' }));
      }
    }
    function refresh(event?: Event) {
      if (event instanceof CustomEvent && event.detail === 'global-provider') return;
      send({ action: 'read' });
    }
    function reset() {
      cancel();
      setRevision('');
      setDraft(undefined);
      setRows([]);
      refresh();
    }
    window.addEventListener('ccgui-binding', reset);
    window.addEventListener('message', receive);
    window.addEventListener('session-suppliers-refresh', refresh);
    refresh();
    return () => {
      cancel();
      window.removeEventListener('ccgui-binding', reset);
      window.removeEventListener('message', receive);
      window.removeEventListener('session-suppliers-refresh', refresh);
    };
  }, [engine, send, cancel]);

  return { rows, busy, error, setError, draft, setDraft, revision, send: (command: Command) => send(command, revision) };
}
