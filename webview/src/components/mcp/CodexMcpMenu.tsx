import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { subscribeCodexIdentity } from '../../../../vscode-webview/codexIdentity';
import { useCodexNativeCatalog } from '../../hooks/useCodexNativeCatalog';
import { useCodexMcpConfig } from './useCodexMcpConfig';
import './CodexMcpMenu.css';

function CodexMcpPanel({ close }: { close: () => void }) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const catalog = useCodexNativeCatalog('codex', '', true, 'mcp');
  const { config, pending, outcome, write, refresh } = useCodexMcpConfig(catalog.reloadMcp);
  const [draft, setDraft] = useState<{ id: string; version: string }>();
  const editing = draft?.id;
  const stale = !!draft && draft.version !== config.version;
  const [invalid, setInvalid] = useState(false);
  const runtime = new Map(catalog.mcpServers.flatMap(server =>
    typeof server.name === 'string' ? [[server.name, server] as const] : []));
  const local = new Map(config.rows.map(row => [row.name, row]));
  const names = [...new Set([...runtime.keys(), ...local.keys()])];
  const busy = pending || catalog.loading;
  useEffect(() => {
    const target = dialog.current;
    target?.showModal();
    return () => target?.close();
  }, []);

  function edit(id?: string) {
    setDraft(id !== undefined && config.version ? { id, version: config.version } : undefined);
    setInvalid(false);
  }

  return <dialog className="codex-mcp" ref={dialog} aria-label={t('mcp.title')} onCancel={close}>
    <header>
      <strong>{t('mcp.title')}</strong>
      <button disabled={busy} onClick={() => { refresh(); catalog.reloadMcp(); }}>
        {t('mcp.reloadRuntime')}
      </button>
      <button onClick={close} aria-label={t('mcp.logs.close')}><span className="codicon codicon-close" /></button>
    </header>
    {outcome && <p role="status">{t('mcp.' + outcome)}</p>}
    {catalog.error && <p role="alert">{t('mcp.nativeError')}</p>}
    {config.issue && <p>{t('mcp.' + config.issue)}</p>}
    {!names.length && <p>{t(catalog.loading ? 'mcp.loading' : 'mcp.noServers')}</p>}
    {names.map(name => {
      const status = runtime.get(name);
      const row = local.get(name);
      const tools: unknown = status?.tools;
      return <section key={name}>
        <div>
          {row && <input type="checkbox" aria-label={name} checked={row.enabled} disabled={!config.version || busy || !!draft}
            onChange={() => void write('toggle', name, { enabled: !row.enabled })} />}
          <strong>{name}</strong>
          {row?.editable && <>
            <button disabled={!config.version || busy || !!draft} onClick={() => edit(name)}>{t('mcp.edit')}</button>
            <button disabled={!config.version || busy || !!draft} onClick={() => void write('delete', name)}>{t('mcp.delete')}</button>
          </>}
        </div>
        <small>{t('mcp.nativeRuntime.' + (status?.runtimeStatus ?? (row?.enabled ? 'notStarted' : 'disabled')))}</small>
        {Array.isArray(tools) && tools.length > 0 && <details>
          <summary>{t('mcp.nativeToolCount', { count: tools.length })}</summary>
          {tools.filter(tool => typeof tool === 'string').join(', ')}
        </details>}
      </section>;
    })}
    {editing === undefined
      ? config.version && <button disabled={busy} onClick={() => edit('')}>{t('mcp.add')}</button>
      : <form key={editing} onSubmit={event => {
          event.preventDefault();
          if (stale || busy) return;
          const values = new FormData(event.currentTarget);
          const name = editing || String(values.get('name')).trim();
          let server: unknown;
          try { server = JSON.parse(String(values.get('spec'))); }
          catch { setInvalid(true); return; }
          setInvalid(false);
          void write(editing ? 'update' : 'add', name, { server }).then(ok => { if (ok) edit(); });
        }}>
          <input required pattern="[a-zA-Z0-9_\-]{1,100}" defaultValue={editing} readOnly={!!editing}
            name="name" aria-label={t('mcp.serverName')} placeholder={t('mcp.serverName')} />
          <label>{t('mcp.transportHint')}
            <textarea required name="spec" rows={4} placeholder='{"command":"fixture","args":[]}' />
          </label>
          {stale && <p role="alert">{t('vscode.ecosystem.staleDraft', { defaultValue: i18n.language.startsWith('zh')
            ? '配置已刷新。请复制草稿，取消编辑并重新核对配置。'
            : 'The configuration was refreshed. Copy your draft, cancel editing and review the latest configuration.' })}</p>}
          {invalid && <p role="alert">{t('mcp.writeError')}</p>}
          <div>
            <button type="submit" disabled={busy || !config.version || stale}>{t('common.save')}</button>
            <button type="button" disabled={pending} onClick={() => edit()}>{t('mcp.cancel')}</button>
          </div>
        </form>}
  </dialog>;
}

export function CodexMcpMenu() {
  const [open, setOpen] = useState(false);
  const { t } = useTranslation();
  useEffect(() => subscribeCodexIdentity(() => setOpen(false)), []);
  return <>
    <button className="context-tool-btn has-tooltip" data-codex-mcp data-tooltip={t('mcp.title')}
      aria-label={t('mcp.title')} onClick={() => setOpen(true)}>
      <span className="codicon codicon-plug" />
    </button>
    {open && createPortal(<CodexMcpPanel close={() => setOpen(false)} />, document.body)}
  </>;
}
