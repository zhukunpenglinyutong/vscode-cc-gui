import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { McpLogEntry, McpServer, McpServerStatusInfo } from '../webview/src/types/mcp';
import type { ServerToolsState } from '../webview/src/components/mcp/types';
import type { McpProvider } from '../webview/src/components/mcp/providerSelection';
import { McpHeader } from '../webview/src/components/mcp/McpSettingsSection/McpHeader';
import { McpServerList } from '../webview/src/components/mcp/McpSettingsSection/McpServerList';
import { McpHelpDialog } from '../webview/src/components/mcp/McpHelpDialog';
import { McpLogDialog } from '../webview/src/components/mcp/McpLogDialog';
import { getStatusLabel } from '../webview/src/components/mcp/utils';
import { useCodexNativeCatalog } from '../webview/src/hooks/useCodexNativeCatalog';
import styles from '../webview/src/components/settings/shared/grouped-list.module.less';
import { browseActions, CatalogDraft, Feedback, useLabels } from './CatalogEditor';
import { useEcosystem, type Row } from './useEcosystem';

function runtimeStatus(value: unknown): McpServerStatusInfo['status'] | undefined {
  switch (value) {
    case 'connected': case 'failed': case 'disabled': return value;
    case 'authenticationRequired': return 'needs-auth';
    case 'starting': return 'pending';
  }
}

// Configured rows own the actions. Runtime metadata can only annotate an exact name match.
function mapServers(config: Row[], statuses: Record<string, unknown>[]) {
  const runtime = new Map(statuses.map(s => [s.name, s]));
  const byId = new Map<string, Row>();
  const servers: McpServer[] = [];
  const serverStatus = new Map<string, McpServerStatusInfo>();
  const serverTools: ServerToolsState = {};
  for (const row of config) {
    const id = row.scope + ':' + row.id;
    byId.set(id, row);
    servers.push({ id, name: row.name, enabled: row.enabled === true, server: {} });
    const info = runtime.get(row.name);
    const status = runtimeStatus(info?.runtimeStatus);
    if (status) serverStatus.set(id, { name: row.name, status });
    if (Array.isArray(info?.tools) && row.enabled) {
      const tools = info.tools.flatMap((name: unknown) => typeof name === 'string' ? [{ name }] : []);
      serverTools[id] = { tools, loading: false };
    }
  }
  return { byId, servers, serverStatus, serverTools };
}

type Counts = Partial<Record<McpProvider, number>>;

export function McpCatalog({ currentProvider }: { currentProvider: string }) {
  const [engine, setEngine] = useState<McpProvider>(currentProvider === 'codex' ? 'codex' : 'claude');
  const [counts, setCounts] = useState<Counts>({});
  return <Servers key={engine} {...{ engine, counts }} active={currentProvider === engine}
    select={(next, count) => { setCounts({ ...counts, [engine]: count }); setEngine(next); }} />;
}

interface Props {
  engine: McpProvider;
  active: boolean;
  counts: Counts;
  select: (next: McpProvider, count: number) => void;
}

function Servers({ engine, active, counts, select }: Props) {
  const { t } = useTranslation();
  const l = useLabels();
  const codex = engine === 'codex';
  const native = useCodexNativeCatalog(engine, '', active && codex, 'mcp');
  const lib = useEcosystem('mcp', engine, 'global', true, active && codex ? native : undefined);
  const [expanded, setExpanded] = useState(new Set<string>());
  const [dialog, setDialog] = useState<'log' | 'help'>();
  const [logs, setLogs] = useState<McpLogEntry[]>([]);
  const { byId, servers, serverStatus, serverTools } = useMemo(
    () => mapServers(lib.rows, active && codex && !native.loading && !native.error ? native.mcpServers : []),
    [lib.rows, active, codex, native.loading, native.error, native.mcpServers]);

  useEffect(() => {
    if (native.loading || (!lib.version && !lib.error)) return;
    const failed = !!(lib.error || native.error);
    const entry: McpLogEntry = {
      id: crypto.randomUUID(), timestamp: new Date(), serverName: engine, level: failed ? 'warn' : 'info',
      message: failed ? l('incomplete', '列表或状态读取未完成，请刷新。', 'Incomplete list or status. Refresh to retry.')
        : l('knownStatus', '已获取连接状态', 'Received connection status') + ' ' + serverStatus.size + ' / ' + servers.length,
    };
    setLogs(previous => [...previous.slice(-49), entry]);
  }, [lib.version, lib.error, native.loading, native.error, engine, serverStatus, servers]);

  if (lib.draft || lib.market.length) return <CatalogDraft lib={lib} tab="mcp" />;
  const locked = lib.busy;
  const providerCounts = { ...counts, [engine]: servers.length };
  const header = <>
    <McpHeader t={t} provider={engine} counts={providerCounts} onProviderChange={next => select(next, servers.length)}
      logCount={logs.length} loading={locked} locked={locked}
      canAdd={!locked && !!(lib.version || lib.versionFor('project'))}
      onShowHelp={() => setDialog('help')} onShowLog={() => setDialog('log')}
      onRefresh={() => { lib.request('list'); if (active && codex) native.refresh(); }}
      addActions={[
        { label: t('mcp.manualConfig'), icon: <span aria-hidden="true" className="codicon codicon-code" />,
          run: () => lib.setDraft({ name: '', body: '', scope: lib.version ? 'global' : 'project' }) },
        { label: l('market', '内置市场', 'Marketplace'), icon: <span aria-hidden="true" className="codicon codicon-package" />,
          run: () => lib.request('market') },
        ...browseActions('mcp', lib, l),
      ]} />
    <Feedback lib={lib} />
    {native.error && <p role="alert">{t('mcp.nativeError')}</p>}
  </>;
  return <div className={'mcp-settings-section ' + styles.panel}>
    <McpServerList {...{ servers, header, serverStatus, serverTools, t }}
      loading={locked} expandedServers={expanded} isCodexMode={codex}
      onToggleExpand={id => setExpanded(prev => new Set(prev.has(id) ? [] : [id]))}
      onToggleServer={(server, enabled) => {
        const row = byId.get(server.id);
        if (row) lib.request('toggle', { id: row.id, enabled }, row.scope);
      }}
      onEdit={server => {
        const row = byId.get(server.id);
        if (row) lib.setDraft({ name: row.name, id: row.id, body: '', scope: row.scope });
      }}
      onDelete={server => {
        const row = byId.get(server.id);
        if (row) lib.request('delete', { id: row.id }, row.scope);
      }}
      accessFor={server => {
        const row = byId.get(server.id);
        const scope = row?.scope === 'project' ? l('project', '当前项目', 'Project') : l('global', '全局', 'Global');
        const tools = serverTools[server.id]?.tools;
        return {
          scope: codex ? undefined : scope, disabled: locked || !row || !lib.versionFor(row.scope),
          toggleable: row?.toggleable !== false, editable: row?.editable !== false, removable: row?.removable !== false,
          details: <div className={styles.hint}>
            {getStatusLabel(row?.enabled ? serverStatus.get(server.id)?.status : 'disabled', t)}
            {row?.editable === false && <p>{row.toggleable === false
              ? l('managed', '受管理的配置，只读', 'Managed configuration · read only')
              : l('custom', '自定义配置，仅可切换状态', 'Custom configuration · toggle only')}</p>}
            {tools && <p>{t('mcp.nativeToolCount', { count: tools.length })} {tools.map(tool => tool.name).join(', ')}</p>}
          </div>,
        };
      }} />
    {dialog === 'help' && <McpHelpDialog onClose={() => setDialog(undefined)} />}
    {dialog === 'log' && <McpLogDialog logs={logs} onClear={() => setLogs([])} onClose={() => setDialog(undefined)} />}
  </div>;
}
