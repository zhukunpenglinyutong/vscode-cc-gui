import { useEffect, useRef, useState } from 'react';
import { isRecord } from '../../../../vscode-webview/pageState';
import { sendBridgeEvent } from '../../utils/bridge';

type ConfigRow = { name: string; enabled: boolean; editable: boolean };
type Config = { version?: string; rows: ConfigRow[]; issue?: 'readOnly' | 'readError' };
type Action = 'add' | 'update' | 'toggle' | 'delete';

const read = 'get_codex_mcp_servers';

function readRows(data: unknown): ConfigRow[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap(row => isRecord(row) && typeof row.name === 'string' && typeof row.enabled === 'boolean'
    ? [{ name: row.name, enabled: row.enabled, editable: row.editable === true }] : []);
}

/** Runtime status and persisted settings have different sources and outcomes.
 * In particular, reload can fail after a successful write. */
export function useCodexMcpConfig(reload: () => void) {
  const [config, setConfig] = useState<Config>({ rows: [] });
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [outcome, setOutcome] = useState<'saved' | 'writeError'>();
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    const requestId = crypto.randomUUID();
    const failed = () => setConfig({ rows: [], issue: 'readError' });
    const timer = setTimeout(() => { cleanup(); failed(); }, 10_000);
    const receive = (event: Event) => {
      const value: unknown = event instanceof CustomEvent ? event.detail : undefined;
      if (!isRecord(value) || value.requestType !== read || value.requestId !== requestId) return;
      cleanup();
      if (value.error === 'unauthorized') setConfig({ rows: [], issue: 'readOnly' });
      else if (value.error || typeof value.version !== 'string' || !Array.isArray(value.data)) failed();
      else setConfig({ rows: readRows(value.data), version: value.version });
    };
    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener('codex-native-data', receive);
    }
    window.addEventListener('codex-native-data', receive);
    if (!sendBridgeEvent(read, JSON.stringify({ requestId }))) {
      cleanup();
      failed();
    }
    return () => { live.current = false; cleanup(); };
  }, [revision]);

  const refresh = () => {
    setConfig(value => ({ rows: value.rows }));
    setRevision(value => value + 1);
  };

  const write = async (action: Action, id: string, patch: object = {}) => {
    if (!config.version || pending) return false;
    setPending(true);
    setOutcome(undefined);
    const binding = window.__ccguiBinding;
    const payload = JSON.stringify({ id, version: config.version, ...patch });
    const accepted = await window.__ccguiRequest?.(action + '_codex_mcp_server:' + payload).catch(() => false);
    if (!live.current || binding !== window.__ccguiBinding) return false;
    setOutcome(accepted ? 'saved' : 'writeError');
    setPending(false);
    refresh();
    if (accepted) reload();
    return accepted;
  };
  return { config, pending, outcome, write, refresh };
}
