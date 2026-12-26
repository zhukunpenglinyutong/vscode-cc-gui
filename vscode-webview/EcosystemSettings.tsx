import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { useCodexSkills } from '../webview/src/contexts/CodexSkillsContext';
import { ListGroup } from '../webview/src/components/settings/shared/GroupedList';
import { PreviewTrigger } from '../webview/src/components/settings/preview/SettingRow';
import agents from '../webview/src/components/settings/AgentSection/style.module.less';
import controls from '../webview/src/components/settings/HooksSettingsSection/style.module.less';
import { useEcosystem, type Row, type Tab } from './useEcosystem';
import './ecosystem.css';

const transport = '{"command":"example","args":[]}';
const skill = '---\nname: example\ndescription: Describe when to use this skill\n---\n';
const marketURL = { skills: 'https://skills.sh/', mcp: 'https://registry.modelcontextprotocol.io/' };

interface Props {
  currentProvider: string;
  tab: Tab;
}

export default function EcosystemSettings(props: Props) {
  return <Section key={props.tab + props.currentProvider} {...props} />;
}

function useLabels() {
  const { t, i18n } = useTranslation();
  return (key: string, zh: string, en: string) => t('vscode.ecosystem.' + key,
    { defaultValue: i18n?.language?.startsWith('zh') ? zh : en });
}

function Section({ tab, currentProvider }: Props) {
  const { t } = useTranslation();
  const l = useLabels();
  const [engine, setEngine] = useState(tab !== 'agents' && currentProvider === 'codex' ? 'codex' : 'claude');
  const [scope, setScope] = useState('global');
  const [locked, setLocked] = useState(false);
  const scoped = tab !== 'agents' && !(tab === 'mcp' && engine === 'codex');
  const List = tab === 'skills' && engine === 'codex' && currentProvider === 'codex' ? CodexSkills : Catalog;
  const descriptions = {
    mcp: t('settings.mcpDesc'),
    agents: l('agentLibrary', '管理全局代理提示词，可复制到对话中使用。', 'Manage global agent prompts and copy them into chats.'),
    skills: t('settings.skillsDesc'),
    prompts: l('promptLibrary', '按渠道与范围管理提示词，复制后可粘贴到对话中。', 'Organize prompts by provider and scope, then copy them into chats.'),
  };
  return <section className="ccgui-eco">
    <header className="skills-page-header">
      <h3>{t('settings.' + tab)}</h3>
      <p>{descriptions[tab]}</p>
    </header>
    {tab !== 'agents' && <div className="eco-filters">
      <div className="mcp-provider-tabs" role="group" aria-label={t('settings.hooks.provider')}>
        {['claude', 'codex'].map(id => <button key={id} disabled={locked} aria-pressed={id === engine}
          className={id === engine ? 'active' : ''}
          onClick={() => { if (engine !== id) setScope('global'); setEngine(id); }}>
          <span aria-hidden="true" className={'codicon codicon-' + (id === 'claude' ? 'hubot' : 'terminal')} />
          {id === 'claude' ? 'Claude' : 'Codex'}
        </button>)}
      </div>
      {scoped && <div className="eco-scope" role="group" aria-label={t('settings.hooks.scope')}>
        {['global', 'project'].map(id => <button disabled={locked} key={id} aria-pressed={id === scope}
          onClick={() => setScope(id)}>
          <span aria-hidden="true" className={'codicon codicon-' + (id === 'global' ? 'globe' : 'folder')} />
          {id === 'global' ? l('global', '全局', 'Global') : l('project', '当前项目', 'Project')}
        </button>)}
      </div>}
    </div>}
    <List key={engine + scope} {...{ tab, engine, scope, setLocked }} />
  </section>;
}

function errorText(code: string, l: ReturnType<typeof useLabels>) {
  switch (code) {
    case 'conflict': return l(code, '配置已变更或名称重复，请复制草稿，关闭编辑后刷新。', 'Configuration changed or name already exists. Copy your draft, close the editor and refresh.');
    case 'cancelled': return l(code, '已取消或确认超时。', 'Cancelled or confirmation expired.');
    case 'unauthorized': return l(code, '请先在供应商设置中授权 Codex 本地配置。', 'Authorize local Codex configuration in Providers first.');
    case 'untrusted': return l(code, '请打开受信任的本地工作区。', 'Open a trusted local workspace.');
    case 'native': return l(code, 'Codex 技能列表未完整加载，请检查 CLI 和 SKILL.md 后刷新。', 'Incomplete Codex skills list. Check the CLI and SKILL.md, then refresh.');
    case 'dirty': return l(code, '配置文件有未保存修改，请保存后刷新。', 'Save pending file edits, then refresh.');
    case 'large': return l(code, '内容为空或超出大小限制，请检查文件。', 'Check for empty or oversized files.');
    case 'invalid': return l(code, '请检查名称、内容和配置格式。', 'Check the name, body and configuration format.');
    case 'timeout': return l(code, '等待超时，请先刷新核实结果。', 'Timed out. Refresh to verify changes first.');
    case 'copy': return l(code, '无法访问剪贴板，请打开编辑器手动复制。', 'Clipboard unavailable. Copy from the editor instead.');
    case 'unsafe': return l(code, '路径不安全，请检查链接和工作区范围。', 'Check for links or overlapping workspace and configuration directories.');
    default: return l('failed', '操作未确认，请核对文件格式和权限后刷新。', 'Operation unconfirmed. Check file format and permissions, then refresh.');
  }
}

type Library = ReturnType<typeof useEcosystem>;

function ImportText({ tab, lib }: { tab: Tab; lib: Library }) {
  const l = useLabels();
  const input = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  return <>
    <button type="button" className={controls.secondaryButton} disabled={reading} onClick={() => input.current?.click()}>
      <span className="codicon codicon-folder-opened" aria-hidden="true" />
      {l('importText', '从本地文件填入草稿', 'Load draft from file')}
    </button>
    <input hidden type="file" ref={input} accept={tab === 'mcp' ? '.json' : '.md,.txt'} onChange={async e => {
      const field = e.currentTarget;
      const file = field.files?.[0];
      field.value = '';
      if (!file) return;
      if (file.size > (tab === 'mcp' ? 8192 : 100000)) { lib.setError('large'); return; }
      setReading(true);
      try {
        const body = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        if (input.current !== field) return;
        lib.setDraft(current => current && !current.body.trim() ? { ...current, body } : current);
      } catch {
        if (input.current === field) lib.setError('invalid');
      } finally {
        if (input.current === field) setReading(false);
      }
    }} />
  </>;
}

function Editor({ lib, tab, close }: { lib: Library; tab: Tab; close: () => void }) {
  const l = useLabels();
  const { draft, setDraft, busy, version, request } = lib;
  if (!draft) return null;
  const connection = tab === 'mcp';
  const identifier = connection || tab === 'skills';
  return <fieldset className="eco-editor" disabled={busy}>
    <label>{l('name', '名称', 'Name')}
      <input value={draft.name} disabled={identifier && !!draft.id}
        placeholder={identifier ? 'example-name' : undefined}
        maxLength={identifier ? 80 : tab === 'agents' ? 20 : 30}
        onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
    {connection && draft.id && <p>{l('connections', '已有地址、参数与密钥不会返回页面，请重新填写连接。', 'Stored addresses, arguments and secrets stay private. Re-enter the connection details.')}</p>}
    {connection && <p>{l('transport', '仅支持无凭据的 stdio 或 HTTP 连接。确认前请检查命令和地址。', 'Use credential-free stdio or HTTP. Review commands and addresses before confirming.')}{' '}
      <code>{transport}</code> / <code>{'{"url":"https://example.org/mcp"}'}</code></p>}
    <label>{connection ? 'JSON' : tab === 'skills' ? 'SKILL.md' : l('body', '提示词', 'Prompt')}
      <textarea placeholder={tab === 'skills' ? skill : connection ? transport : undefined} rows={10} value={draft.body} spellCheck={false}
        maxLength={connection ? 8192 : 100000} onChange={e => setDraft({ ...draft, body: e.target.value })} /></label>
    <div className="eco-actions">
      {!draft.body.trim() && <ImportText {...{ lib, tab }} />}
      <button className={controls.primaryButton} disabled={!version || !draft.name.trim() || !draft.body.trim()}
        onClick={() => request(draft.id ? 'edit' : 'add', draft)}>{l('save', '保存', 'Save')}</button>
      <button className={controls.secondaryButton} onClick={close}>{l('close', '取消', 'Cancel')}</button>
    </div>
  </fieldset>;
}

type OpenEditor = (name: string, body: string, id?: string) => void;

interface EntryProps {
  row: Row;
  tab: Tab;
  lib: Library;
  edit: OpenEditor;
}

function CatalogRow({ row, tab, lib, edit }: EntryProps) {
  const l = useLabels();
  const [expanded, setExpanded] = useState(false);
  const { request, busy, version } = lib;
  const canExpand = !!row.body || row.editable !== false || row.removable !== false;
  const prompt = tab === 'agents' || tab === 'prompts';
  const status = row.enabled ? l('on', '已启用', 'Enabled') : l('off', '已停用', 'Disabled');
  const preview = row.body && row.body.length > 90 ? row.body.slice(0, 90) + '…' : row.body;
  const name = row.nativeName || row.name;
  const description = prompt ? preview
    : tab === 'skills' && row.toggleable === false ? l('nativeSkill', '由 Codex 管理，只读', 'Managed by Codex · read only')
    : row.toggleable === false ? l('managed', '由上级配置控制', 'Managed by parent configuration')
    : row.editable === false ? l('custom', '自定义配置，仅可切换状态', 'Custom configuration · toggle only')
    : status;
  return <article className={agents.agentCard + ' eco-card'}>
    <div className="eco-row">
      {row.enabled !== undefined && <button role="switch" aria-label={name} aria-checked={row.enabled}
        title={status} disabled={busy || !version || row.toggleable === false}
        className={controls.toggleButton + ' ' + (row.enabled ? controls.toggleButtonEnabled : controls.toggleButtonDisabled)}
        onClick={() => request('toggle', { id: row.id, enabled: !row.enabled })}>
        <span className={'codicon codicon-' + (row.enabled ? 'check' : 'circle-slash')} aria-hidden="true" />
      </button>}
      <button className="eco-summary" aria-label={name} aria-expanded={canExpand ? expanded : undefined}
        disabled={!canExpand} title={row.skillPath || name} onClick={() => setExpanded(!expanded)}>
        {tab === 'skills' && row.enabled !== undefined
          ? <span className="codicon codicon-folder" aria-hidden="true" />
          : <span className={agents.agentIcon} aria-hidden="true">
            <span className={'codicon codicon-' + (prompt ? 'robot' : 'server')} />
          </span>}
        <span className={agents.agentInfo + ' eco-info'}>
          <span className={agents.agentName}>{name}</span>
          {description && <span className={agents.agentPrompt} title={description}>{description}</span>}
        </span>
        {canExpand && <span aria-hidden="true" className={'codicon codicon-chevron-' + (expanded ? 'down' : 'right')} />}
      </button>
    </div>
    {expanded && canExpand && <EntryActions {...{ row, tab, lib, edit }} />}
  </article>;
}

function EntryActions({ row, tab, lib, edit }: EntryProps) {
  const l = useLabels();
  const [copied, setCopied] = useState(false);
  const { request, setError, busy, version } = lib;
  async function copy() {
    try {
      await navigator.clipboard.writeText(row.body ?? '');
      setCopied(true);
    } catch { setError('copy'); }
  }
  return <div className="eco-actions">
    {tab === 'skills' && row.removable !== false && <p>{l('skillFiles',
      '删除时仅将 SKILL.md 移入回收站，保留附属文件。', 'Deleting moves only SKILL.md to the trash. Other files are kept.')}</p>}
    {row.body && <button disabled={busy || !version} onClick={copy}>
      <span className={'codicon codicon-' + (copied ? 'check' : 'copy')} aria-hidden="true" />
      {copied ? l('copied', '已复制', 'Copied') : l('copy', '复制', 'Copy')}
    </button>}
    {row.editable !== false && <button disabled={busy || !version} onClick={() => edit(row.name, row.body ?? '', row.id)}>
      <span className="codicon codicon-edit" aria-hidden="true" />{l('edit', '编辑', 'Edit')}
    </button>}
    {row.removable !== false && <button disabled={busy || !version} className="eco-delete" onClick={() => request('delete', { id: row.id })}>
      <span className="codicon codicon-trash" aria-hidden="true" />{l('delete', '删除', 'Delete')}
    </button>}
  </div>;
}

function Toolbar({ tab, lib, edit, query, setQuery }: {
  tab: Tab; lib: Library; edit: OpenEditor; query: string; setQuery: (query: string) => void;
}) {
  const l = useLabels();
  const { busy, version, rows, request, market, setMarket, online } = lib;
  const refresh = l('refresh', '刷新', 'Refresh');
  const filter = l('filter', '按名称搜索', 'Search by name');
  const external = tab === 'skills' || tab === 'mcp';
  return <>
    <div className="eco-toolbar">
      {rows.length > 0 && <label className="eco-search">
        <span aria-hidden="true" className="codicon codicon-search" />
        <input type="search" value={query} aria-label={filter} placeholder={filter} onChange={e => setQuery(e.target.value)} />
      </label>}
      <button className={controls.iconButton} disabled={busy} title={refresh} aria-label={refresh} onClick={() => request('list')}>
        <span aria-hidden="true" className="codicon codicon-refresh" />
      </button>
      <button disabled={busy || !version} className={controls.primaryButton} onClick={() => edit('', '')}>
        <span aria-hidden="true" className="codicon codicon-add" />{l('add', '添加', 'Add')}
      </button>
    </div>
    {external && <div className="eco-markets">
      {tab === 'mcp' && <button disabled={busy || !version} aria-expanded={!!market.length}
        onClick={() => market.length ? setMarket([]) : request('market')}>
        <span className="codicon codicon-extensions" aria-hidden="true" />{l('market', '内置市场', 'Marketplace')}
      </button>}
      {online && <button onClick={() => sendBridgeEvent('open_browser_external', marketURL[tab])}>
        <span className="codicon codicon-link-external" aria-hidden="true" />{l('browse', '浏览在线市场', 'Browse online')}
      </button>}
      {!online && version && <p>{l('offline', '离线模式下不访问在线市场。可手动添加已核实的本地声明。', 'Online browsing is disabled offline. Add a reviewed local declaration manually.')}</p>}
    </div>}
    {!!market.length && <div className="eco-editor">
      <p>{l('preview', '选择模板预览本地命令。请核实来源和包名，保存后客户端可能下载并执行。', 'Preview a command. Verify package names and sources. Clients may download and run saved commands.')}</p>
      <div className="eco-actions">{market.map(row =>
        <button className={controls.secondaryButton} key={row.id} disabled={busy} onClick={() => edit(row.name, row.body ?? '')}>{row.name}</button>)}</div>
    </div>}
  </>;
}

type CatalogProps = { tab: Tab; engine: string; scope: string; setLocked: (locked: boolean) => void };

function CodexSkills(props: CatalogProps) {
  const native = useCodexSkills();
  return <Catalog {...props} native={native} />;
}

function Catalog({ tab, engine, scope, setLocked, native }: CatalogProps & { native?: ReturnType<typeof useCodexSkills> }) {
  const l = useLabels();
  const { t } = useTranslation();
  const lib = useEcosystem(tab, engine, scope, true, native);
  const { rows, setMarket, draft, setDraft, error, setError, busy, version } = lib;
  const [query, setQuery] = useState('');
  useEffect(() => setLocked(!!draft || busy), [draft, busy, setLocked]);
  const edit: OpenEditor = (name, body, id) => {
    setDraft({ id, name, body });
    setMarket([]);
    setLocked(true);
  };
  const close = () => { setLocked(false); setDraft(undefined); setError(''); };
  const visible = rows.filter(row => (row.nativeName || row.name).toLowerCase().includes(query.trim().toLowerCase()));
  const groups = new Map<string, typeof rows>();
  for (const row of visible) {
    let title = '';
    if (tab === 'skills') {
      title = scope === 'global' ? l('global', '全局', 'Global') : l('project', '当前项目', 'Project');
    } else if (tab === 'mcp') {
      // A configured server can be enabled while the runtime is disconnected.
      title = row.enabled ? l('on', '已启用', 'Enabled') : l('off', '已停用', 'Disabled');
    }
    if (!groups.has(title)) groups.set(title, []);
    groups.get(title)?.push(row);
  }
  return <>
    {!draft && (tab === 'skills' || tab === 'mcp') &&
      <PreviewTrigger id={tab === 'skills' ? 'skill' : 'mcp'} label={t('settings.lists.preview')} />}
    {!draft && <Toolbar {...{ tab, lib, edit, query, setQuery }} />}
    {!draft && lib.refreshed && <p role="status">{t('skills.refreshed')}</p>}
    {error && <p role="alert">{errorText(error, l)}</p>}
    {busy && <p role="status"><span className="codicon codicon-loading codicon-modifier-spin" aria-hidden="true" />
      {l('waiting', '等待宿主确认…', 'Waiting for host…')}</p>}
    {draft ? <Editor lib={lib} tab={tab} close={close} /> : <div className={agents.agentList}>
      {!visible.length && !!version && !busy && <div className={agents.emptyState}>
        <span className="codicon codicon-inbox" aria-hidden="true" />
        {l('empty', '此范围没有匹配的条目', 'No matching entries in this scope')}
      </div>}
      {Array.from(groups, ([title, items]) => {
        const cards = items.map(row => <CatalogRow key={row.id} {...{ row, tab, lib, edit }} />);
        return title ? <ListGroup key={title} title={title} count={items.length}>{cards}</ListGroup> : cards;
      })}
    </div>}
  </>;
}
