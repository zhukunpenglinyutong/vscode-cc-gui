import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SPECIAL_PROVIDER_IDS } from '../webview/src/types/provider';
import BackupSection from '../webview/src/components/settings/BackupSection';
import { useProviderBackup, type Engine } from '../webview/src/components/settings/useProviderBackup';
import type { ProviderManageTab } from '../webview/src/components/settings/ProviderTabSection';
import { useDragSort } from '../webview/src/components/settings/hooks/useDragSort';
import ProviderListItem from '../webview/src/components/settings/ProviderList/ProviderListItem';
import CliLoginCard from '../webview/src/components/settings/CodexProviderSection/CliLoginCard';
import SpecialProviderCard from '../webview/src/components/settings/ProviderList/SpecialProviderCard';
import tabs from '../webview/src/components/settings/ProviderTabSection/style.module.less';
import styles from '../webview/src/components/settings/ProviderList/style.module.less';
import ProviderToolbar from './ProviderToolbar';
import PluginModels from './PluginModels';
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
      case 'externalAuth': return label(reason, '包含外部认证或自定义请求参数，请在来源工具中管理。', 'Manage external authentication or custom request options in the original tool.');
      case 'extraSettings': return label(reason, '包含工具配置。请从 CC Switch 重新导入，或单独添加 API 供应商。', 'Includes tool settings. Reimport from CC Switch or add a separate API provider.');
      case 'codexConflict': return label(reason, '本机 Codex 已有其他工具管理的服务地址或登录信息，未覆盖。请使用本地配置，或在聊天区只切换当前会话。', 'Local Codex routing or credentials are managed separately and were preserved. Use local settings or switch only the current chat.');
      case 'claudeConflict': return label(reason, '本机 Claude 的服务地址或登录信息存在冲突，已保留原设置。请检查 settings.json，或只切换当前会话。', 'Local Claude routing or credentials conflict. Your settings were preserved. Check settings.json or switch only the current chat.');
      case 'invalidRoute': return label(reason, '请检查 Codex 的 model_provider 和对应的服务地址，修正后重新导入，或单独添加供应商。', 'Check the Codex model_provider and its endpoint, then reimport or add a separate provider.');
      case 'launchSettings': return label(reason, '包含 PATH 等影响进程启动的环境变量，请移除后重新导入。', 'Remove process environment overrides such as PATH and reimport.');
      case 'invalidEndpoint': return label(reason, '请在来源工具中改用 HTTPS 或本机 HTTP 地址，去掉凭据和查询参数后重新导入。', 'Reimport with an HTTPS or local HTTP URL without credentials or query parameters.');
      case 'invalidProfile': return label(reason, '配置格式不受支持，请检查来源配置后重新导入。', 'Unsupported configuration. Check the original settings and import again.');
      case 'missingKey': return label(reason, '请点击编辑，保存时补充 API 密钥。', 'Edit and save this provider to enter an API key.');
      default: return label('failed', '操作失败，请检查配置文件、访问权限并刷新。', 'Check the configuration, file permissions and refresh.');
    }
  }
  return { label, t, error };
}

type Profile = ReturnType<typeof useProviderSettings>;

function Editor({ engine, profile }: { engine: Engine; profile: Profile }) {
  const { label, t } = useLabels();
  const rotateHint = useId();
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
    {details.remark === null ? <small>{label('preserveRemark', '导入的备注无法在此编辑，保存时会保留原文。',
      'This imported note cannot be edited here. Saving will keep the original note.')}</small> : <label>{label('remark', '备注', 'Remark')}
      <input maxLength={512} value={details.remark} onChange={e => edit({ remark: e.target.value })} />
    </label>}
    {id && <>
      <label><input type="checkbox" checked={rotate} aria-describedby={rotateHint}
        onChange={e => setDraft({ ...draft, rotate: e.target.checked })} />
        {label('rotate', '更换密钥', 'Replace API key')}</label>
      <small id={rotateHint}>{label('rotateHint', '勾选后点击「保存」并确认，再在 VS Code 的密码框中输入新密钥。',
        'Check this box, click Save and confirm. Enter the new key in the VS Code password prompt.')}</small>
    </>}
    <small>{label('key', '仅支持 HTTPS 或本机 HTTP。新增、更换地址或认证方式时，VS Code 会单独询问密钥。密钥保存在本机配置文件中。',
      'Use HTTPS or local HTTP. VS Code asks for a key separately for new providers and changes to the endpoint or authentication. Keys are stored in local configuration files.')}</small>
    {stale && <strong role="alert">{label('stale', '此草稿对应旧配置，请核实后取消并重新编辑。', 'This draft refers to an older version. Review it, cancel and edit again.')}</strong>}
    <div className={styles.header}>
      <button type="button" className={styles.btnSecondary} disabled={busy} onClick={() => setDraft(undefined)}>{t('common.cancel')}</button>
      <button type="submit" className={styles.btnPrimary} disabled={busy || stale || !details.name.trim()}>{t('common.save')}</button>
    </div>
  </form>;
}

function ProviderCards({ engine, profile, disabled }: { engine: Engine; profile: Profile; disabled: boolean }) {
  const { t, label, error } = useLabels();
  const [help, setHelp] = useState('');
  const { rows, send, revision, setDraft, setError } = profile;
  const regular = useMemo(() => rows.filter(row => !row.native), [rows]);
  const drag = useDragSort({ items: regular, onSort: ids => send({ action: 'sort', ids }) });
  return <fieldset className={styles.list + ' ccgui-provider-cards'} disabled={disabled}>
    {rows.filter(row => row.native).map(({ id, active }) => {
      const local = id === SPECIAL_PROVIDER_IDS.LOCAL_SETTINGS;
      const onHelp = () => setHelp(help === id ? '' : id);
      const onRevoke = () => send({ action: 'revoke', id });
      const onEnable = () => send({ action: 'switch', id });
      return engine === 'codex'
        ? <CliLoginCard key={id} isActive={active} onShowHelp={onHelp}
          onRequestAuthorize={onEnable} onRequestDisable={onRevoke} />
        : <SpecialProviderCard key={id} iconClass={local ? 'codicon-file-code' : 'codicon-terminal'}
          name={local ? t('settings.provider.localProviderName') : t('settings.provider.cliLoginProviderName')}
          isActive={active} onHelp={onHelp} onRevoke={onRevoke} onEnable={onEnable} />;
    })}
    {help && <p className="ccgui-provider-help">{help === SPECIAL_PROVIDER_IDS.LOCAL_SETTINGS
      ? label('local', '使用本机 Claude 设置文件。切换前请确认其中的服务地址与凭据。', 'Use local Claude settings. Verify the endpoint and credentials first.')
      : engine === 'codex'
        ? label('codexLocal', '使用本机 Codex 配置和登录信息。取消授权不会退出 CLI。', 'Use local Codex configuration and credentials. Revocation does not sign you out of the CLI.')
        : label('cli', '使用本机 CLI 的已有登录。撤销插件授权不会退出 CLI。', 'Use your existing local CLI login. Revocation does not sign you out of the CLI.')}</p>}
    {regular.map(({ id, name, active, details, canSwitch = !!details, issue }) => {
      const edit = details ? () => {
        setError('');
        setDraft({ details, id, rotate: false, revision });
      } : undefined;
      const remark = issue ? error(issue) : !details ? error('invalidProfile')
        : canSwitch ? details.remark ?? '' : error('missingKey');
      return <ProviderListItem key={id} {...drag}
        brand={{ providerId: engine, baseUrl: details?.endpoint, modelId: details?.model }}
        provider={{ id, name, isActive: active, remark }}
        isDragging={drag.draggedId === id} isDragOver={drag.dragOverId === id}
        onEdit={edit} onConvert={edit}
        onSwitch={canSwitch ? () => send({ action: 'switch', id }) : undefined}
        onDelete={() => send({ action: 'delete', id })} />;
    })}
  </fieldset>;
}

function Providers({ engine }: { engine: Engine }) {
  const { label, error } = useLabels();
  const profile = useProviderSettings(engine);
  const transfer = useProviderBackup(engine);
  const { send, revision, busy, draft, setDraft, setError } = profile;
  const preview = transfer.result && 'preview' in transfer.result ? transfer.result.preview : undefined;
  const disabled = busy || transfer.busy || !!preview || !!draft;
  function add() {
    setError('');
    setDraft({ details: { name: '', model: '', endpoint: '', remark: '', auth: engine === 'claude' ? 'token' : 'key' },
      rotate: false, revision });
  }
  return <div className={styles.container} aria-busy={busy || transfer.busy}>
    <PluginModels engine={engine} />
    <ProviderToolbar engine={engine} disabled={disabled} canAdd={!!revision}
      onRefresh={() => send({ action: 'read' })} onAdd={add} transfer={transfer} />
    {preview?.request.database && <p className="ccgui-provider-help">{label('ccSwitchScope',
      '从 CC Switch 导入供应商时，将跳过 MCP、技能、通知和钩子设置。',
      'CC Switch imports skip MCP, skills, notifications and hooks.')}</p>}
    <BackupSection key={preview?.request.requestId} transfer={transfer} />
    {busy && <p role="status">{label('busy', '正在处理，请留意 VS Code 确认窗口…', 'Working… Check for VS Code prompts.')}</p>}
    {profile.error && <p role="alert">{error(profile.error)}</p>}
    {draft ? <Editor profile={profile} engine={engine} />
      : <ProviderCards engine={engine} profile={profile} disabled={disabled || !revision} />}
  </div>;
}

interface Props { currentProvider: string; initialSubTab?: ProviderManageTab }
const entries: ProviderManageTab[] = ['claude', 'codex', 'cli'];
const icons = { claude: 'vm-connect', codex: 'terminal', cli: 'terminal-bash' };

export default function ProviderSettings({ currentProvider, initialSubTab }: Props) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<ProviderManageTab>(initialSubTab ??
    (currentProvider === 'claude' || currentProvider === 'codex' ? currentProvider : 'cli'));
  return <section className={tabs.providerTabSection + ' ccgui-provider-settings'}>
    <h3 className={tabs.sectionTitle}>{t('settings.providers')}</h3>
    <p className={tabs.sectionDesc}>{t('settings.providersDesc')}</p>
    <div className={tabs.tabSelector + ' ccgui-settings-tabs'} role="tablist" aria-label={t('settings.providers')}>
      {entries.map(id => <button key={id} type="button" role="tab" aria-controls={'panel-' + id} aria-selected={selected === id}
        className={tabs.tabBtn + (selected === id ? ' ' + tabs.active : '')} onClick={() => setSelected(id)}>
        <span className={'codicon codicon-' + icons[id]} aria-hidden="true" />{t('settings.providerTab.' + id)}
      </button>)}
    </div>
    <div id={'panel-' + selected} role="tabpanel" aria-label={t('settings.providerTab.' + selected)}>
      {selected === 'cli' ? <DependenciesSettings currentProvider={currentProvider} /> : <Providers key={selected} engine={selected} />}
    </div>
  </section>;
}
