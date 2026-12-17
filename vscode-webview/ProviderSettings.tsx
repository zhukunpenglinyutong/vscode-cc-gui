import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SPECIAL_PROVIDER_IDS } from '../webview/src/types/provider';
import { BackupActions } from '../webview/src/components/settings/BackupSection';
import type { Engine } from '../webview/src/components/settings/useProviderBackup';
import type { ProviderManageTab } from '../webview/src/components/settings/ProviderTabSection';
import { useDragSort } from '../webview/src/components/settings/hooks/useDragSort';
import ProviderListItem from '../webview/src/components/settings/ProviderList/ProviderListItem';
import SpecialProviderCard from '../webview/src/components/settings/ProviderList/SpecialProviderCard';
import tabs from '../webview/src/components/settings/ProviderTabSection/style.module.less';
import styles from '../webview/src/components/settings/ProviderList/style.module.less';
import DependenciesSettings from './DependenciesSettings';
import { type Details, useProviderSettings } from './useProviderSettings';
import './providerSettings.css';

function useLabels() {
  const { t, i18n } = useTranslation();
  const label = (key: string, zh: string, en: string) =>
    t('vscode.providers.' + key, { defaultValue: i18n.language.startsWith('zh') ? zh : en });
  function error(reason: string) {
    switch (reason) {
      case 'untrusted': return label(reason, '请在受信任的工作区管理供应商。', 'Manage providers in a trusted workspace.');
      case 'cancelled': return label(reason, '已取消，配置保持不变。', 'Cancelled. Configuration unchanged.');
      case 'invalid': return label(reason, '请检查名称、模型、密钥与服务地址。', 'Check the name, model, key and endpoint.');
      case 'active': return label(reason, '请先启用其他供应商，再删除此项。', 'Activate another provider before deleting this one.');
      case 'changed': return label(reason, '配置已变化或存在未保存的编辑。处理后刷新列表。', 'Configuration changed or is unsaved. Review it and refresh.');
      case 'timeout': return label(reason, '请求超时，请刷新列表确认状态。', 'Request timed out. Refresh to check its status.');
      case 'complex': return label(reason, '此配置使用高级或外部认证。请在来源工具中管理。', 'Manage this advanced or external configuration in its original tool.');
      default: return label('failed', '操作失败，请检查配置文件、访问权限并刷新。', 'Check the configuration, file permissions and refresh.');
    }
  }
  return { label, t, error };
}

type Profile = ReturnType<typeof useProviderSettings>;

function Editor({ engine, profile }: { engine: Engine; profile: Profile }) {
  const { label, t } = useLabels();
  const { draft, setDraft, send, busy, revision } = profile;
  if (!draft) return null;
  const { id, details, rotate } = draft;
  const edit = (patch: Partial<Details>) => setDraft({ ...draft, details: { ...details, ...patch } });
  const title = id ? t('common.edit') : label('add', '新增供应商', 'Add provider');
  const stale = draft.revision !== revision;
  return <form aria-label={title} className="provider-editor" onSubmit={event => {
    event.preventDefault();
    if (!busy && !stale) send({ action: id ? 'update' : 'add', id, details, rotate });
  }}>
    <strong>{title}</strong>
    <label>{label('name', '供应商名称', 'Provider name')}
      <input required maxLength={128} value={details.name} onChange={e => edit({ name: e.target.value })} />
    </label>
    <label>{label('endpoint', '服务地址（留空使用官方地址）', 'Base URL (leave empty for official endpoint)')}
      <input type="url" placeholder={engine === 'claude' ? 'https://api.anthropic.com' : 'https://api.openai.com/v1'}
        maxLength={1024} value={details.endpoint} onChange={e => edit({ endpoint: e.target.value })} />
    </label>
    <label>{label('model', '默认模型', 'Default model')}
      <input maxLength={256} value={details.model} onChange={e => edit({ model: e.target.value })} />
    </label>
    {engine === 'claude' && <label>{label('auth', '认证方式', 'Authentication')}
      <select value={details.auth} onChange={e => edit({ auth: e.target.value === 'key' ? 'key' : 'token' })}>
        <option value="token">ANTHROPIC_AUTH_TOKEN</option>
        <option value="key">ANTHROPIC_API_KEY</option>
      </select>
    </label>}
    <label>{label('remark', '备注', 'Remark')}
      <input maxLength={512} value={details.remark} onChange={e => edit({ remark: e.target.value })} />
    </label>
    {id && <label><input type="checkbox" checked={rotate} onChange={e => setDraft({ ...draft, rotate: e.target.checked })} />
      {label('rotate', '更换密钥', 'Replace API key')}</label>}
    <small>{label('key', '仅支持 HTTPS 或本机 HTTP。新增、更换地址或认证方式时，VS Code 会单独询问密钥。密钥保存在本机配置文件中。',
      'Use HTTPS or local HTTP. VS Code asks for a key separately for new providers and changes to the endpoint or authentication. Keys are stored in local configuration files.')}</small>
    {stale && <strong role="alert">{label('stale', '此草稿对应旧配置，请核实后取消并重新编辑。', 'This draft refers to an older version. Review it, cancel and edit again.')}</strong>}
    <div className={styles.header}>
      <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => setDraft(undefined)}>{t('common.cancel')}</button>
      <button type="submit" className={styles.btnPrimary} disabled={busy || stale || !details.name.trim()}>{t('common.save')}</button>
    </div>
  </form>;
}

function Providers({ engine }: { engine: Engine }) {
  const { t, label, error } = useLabels();
  const [help, setHelp] = useState('');
  const profile = useProviderSettings(engine);
  const { rows, send, revision, busy, draft, setDraft, setError } = profile;
  const regular = useMemo(() => rows.filter(row => !row.native), [rows]);
  const drag = useDragSort({ items: regular, onSort: ids => send({ action: 'sort', ids }) });
  const start = (details?: Details, id?: string) => {
    if (!details) return setError('complex');
    setError('');
    setDraft({ details, id, rotate: false, revision });
  };
  return <div className={styles.container} aria-busy={busy}>
    <p className={tabs.sectionDesc}>{label('global',
      '此处修改全局配置，也会影响外部 CLI。仅切换当前会话请使用聊天区的供应商菜单。',
      'Changes affect global settings and external CLI tools. Use the chat provider menu for the current session only.')}</p>
    <div className={styles.header}>
      <button type="button" className={styles.btnSecondary} disabled={busy || !!draft} onClick={() => send({ action: 'read' })}>
        <span className="codicon codicon-refresh" />{label('refresh', '刷新', 'Refresh')}
      </button>
      <button type="button" className={styles.btnPrimary} disabled={busy || !!draft || !revision}
        onClick={() => start({ name: '', model: '', endpoint: '', remark: '', auth: engine === 'claude' ? 'token' : 'key' })}>
        <span className="codicon codicon-add" />{label('add', '新增供应商', 'Add provider')}
      </button>
    </div>
    {busy && <p role="status">{label('busy', '正在处理，请留意 VS Code 确认窗口…', 'Working… Check for VS Code prompts.')}</p>}
    {profile.error && <p role="alert">{error(profile.error)}</p>}
    {draft ? <Editor profile={profile} engine={engine} /> : <>
      <fieldset className={styles.list} disabled={busy || !revision}>
        {rows.filter(row => row.native).map(({ id, active }) => {
          const local = id === SPECIAL_PROVIDER_IDS.LOCAL_SETTINGS;
          return <SpecialProviderCard key={id} iconClass={local ? 'codicon-file-code' : 'codicon-terminal'}
            name={local ? t('settings.provider.localProviderName') : t('settings.provider.cliLoginProviderName')}
            isActive={active} onHelp={() => setHelp(help === id ? '' : id)}
            onRevoke={() => send({ action: 'revoke', id })} onEnable={() => send({ action: 'switch', id })} />;
        })}
        {help && <p>{help === SPECIAL_PROVIDER_IDS.LOCAL_SETTINGS
          ? label('local', '使用本机 Claude 设置文件。切换前请确认其中的服务地址与凭据。', 'Use local Claude settings. Verify the endpoint and credentials first.')
          : label('cli', '使用本机 CLI 的已有登录。撤销插件授权不会退出 CLI。', 'Use your existing local CLI login. Revocation does not sign you out of the CLI.')}</p>}
        {regular.map(row => <ProviderListItem key={row.id} {...drag}
          provider={{ id: row.id, name: row.name, isActive: row.active,
            remark: row.details ? row.details.remark || row.details.endpoint || row.details.model : error('complex') }}
          isDragging={drag.draggedId === row.id} isDragOver={drag.dragOverId === row.id}
          onEdit={() => start(row.details, row.id)} onConvert={() => start(row.details, row.id)}
          onSwitch={id => row.details ? send({ action: 'switch', id }) : setError('complex')}
          onDelete={({ id }) => send({ action: 'delete', id })} />)}
      </fieldset>
    </>}
    <details className="ccgui-backups">
      <summary>{label('backup', '导入、备份与恢复', 'Import, backup and restore')}</summary>
      <BackupActions engine={engine} />
    </details>
  </div>;
}

interface Props { currentProvider: string; initialSubTab?: ProviderManageTab }
const entries: ProviderManageTab[] = ['claude', 'codex', 'cli'];
const icons = { claude: 'vm-connect', codex: 'terminal', cli: 'tools' };

export default function ProviderSettings({ currentProvider, initialSubTab }: Props) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<ProviderManageTab>(initialSubTab ??
    (currentProvider === 'claude' || currentProvider === 'codex' ? currentProvider : 'cli'));
  return <section className={tabs.providerTabSection + ' ccgui-provider-settings'}>
    <h3 className={tabs.sectionTitle}>{t('settings.providers')}</h3>
    <p className={tabs.sectionDesc}>{t('settings.providersDesc')}</p>
    <div className={tabs.tabSelector} role="tablist" aria-label={t('settings.providers')}>
      {entries.map(id => <button key={id} role="tab" aria-selected={selected === id}
        className={tabs.tabBtn + (selected === id ? ' ' + tabs.active : '')} onClick={() => setSelected(id)}>
        <span className={'codicon codicon-' + icons[id]} aria-hidden="true" />{t('settings.providerTab.' + id)}
      </button>)}
    </div>
    {selected === 'cli' ? <DependenciesSettings currentProvider={currentProvider} /> : <Providers key={selected} engine={selected} />}
  </section>;
}
