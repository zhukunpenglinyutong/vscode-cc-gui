import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import agents from '../webview/src/components/settings/AgentSection/style.module.less';
import controls from '../webview/src/components/settings/HooksSettingsSection/style.module.less';
import { Editor, Feedback, useLabels, type Library } from './CatalogEditor';
import { SkillCatalog } from './SkillCatalog';
import { McpCatalog } from './McpCatalog';
import { useEcosystem, type Row, type Scope, type Tab } from './useEcosystem';
import './ecosystem.css';

interface Props {
  currentProvider: string;
  tab: Tab;
}

export default function EcosystemSettings({ currentProvider, tab }: Props) {
  if (tab === 'skills') return <SkillCatalog key={currentProvider} currentProvider={currentProvider} />;
  if (tab === 'mcp') return <McpCatalog key={currentProvider} currentProvider={currentProvider} />;
  return <LibraryPanel key={tab + currentProvider} tab={tab} currentProvider={currentProvider} />;
}

function LibraryPanel({ tab, currentProvider }: Props) {
  const { t } = useTranslation();
  const l = useLabels();
  const [engine, setEngine] = useState(tab !== 'agents' && currentProvider === 'codex' ? 'codex' : 'claude');
  const [scope, setScope] = useState<Scope>('global');
  const lib = useEcosystem(tab, engine, scope);
  const { rows, draft, setDraft, setError, busy, version } = lib;
  const [query, setQuery] = useState('');
  const edit: OpenEditor = (name, body, id) => setDraft({ id, name, body });
  const close = () => { setDraft(undefined); setError(''); };
  const visible = rows.filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="ccgui-eco">
    <header className="skills-page-header">
      <h3>{t('settings.' + tab)}</h3>
      <p>{tab === 'agents' ? l('agentLibrary', '管理全局代理提示词，可复制到对话中使用。', 'Manage global agent prompts and copy them into chats.')
        : l('promptLibrary', '按渠道与范围管理提示词，复制后可粘贴到对话中。', 'Organize prompts by provider and scope, then copy them into chats.')}</p>
    </header>
    {tab === 'prompts' && !draft && <div className="eco-filters">
      <div className="eco-scope" role="group" aria-label={t('settings.hooks.provider')}>
        {['claude', 'codex'].map(id => <button key={id} disabled={busy} aria-pressed={id === engine}
          onClick={() => { if (engine !== id) setScope('global'); setEngine(id); }}>
          {id === 'claude' ? 'Claude' : 'Codex'}
        </button>)}
      </div>
      <div className="eco-scope" role="group" aria-label={t('settings.hooks.scope')}>
        {(['global', 'project'] as const).map(id => <button disabled={busy} key={id} aria-pressed={id === scope}
          onClick={() => setScope(id)}>
          {id === 'global' ? l('global', '全局', 'Global') : l('project', '当前项目', 'Project')}
        </button>)}
      </div>
    </div>}
    {!draft && <Toolbar {...{ lib, edit, query, setQuery }} />}
    <Feedback lib={lib} />
    {draft ? <Editor lib={lib} tab={tab} close={close} /> : <div className={agents.agentList}>
      {!visible.length && !!version && !busy && <div className={agents.emptyState}>
        {l('empty', '此范围没有匹配的条目', 'No matching entries in this scope')}
      </div>}
      {visible.map(row => <CatalogRow key={row.id} {...{ row, lib, edit }} />)}
    </div>}
  </section>;
}

type OpenEditor = (name: string, body: string, id?: string) => void;

interface EntryProps {
  row: Row;
  lib: Library;
  edit: OpenEditor;
}

function CatalogRow({ row, lib, edit }: EntryProps) {
  const [expanded, setExpanded] = useState(false);
  const preview = row.body && row.body.length > 90 ? row.body.slice(0, 90) + '…' : row.body;
  return <article className={agents.agentCard + ' eco-card'}>
    <div className="eco-row">
      <button className="eco-summary" aria-label={row.name} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        <span className={agents.agentIcon} aria-hidden="true"><span className="codicon codicon-robot" /></span>
        <span className={agents.agentInfo + ' eco-info'}>
          <span className={agents.agentName}>{row.name}</span>
          <span className={agents.agentPrompt} title={preview}>{preview}</span>
        </span>
        <span aria-hidden="true" className={'codicon codicon-chevron-' + (expanded ? 'down' : 'right')} />
      </button>
    </div>
    {expanded && <EntryActions {...{ row, lib, edit }} />}
  </article>;
}

function EntryActions({ row, lib, edit }: EntryProps) {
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

function Toolbar({ lib, edit, query, setQuery }: {
  lib: Library; edit: OpenEditor; query: string; setQuery: (query: string) => void;
}) {
  const l = useLabels();
  const { busy, version, rows, request } = lib;
  const refresh = l('refresh', '刷新', 'Refresh');
  const filter = l('filter', '按名称搜索', 'Search by name');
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
  </>;
}
