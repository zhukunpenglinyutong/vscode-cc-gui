import { useState, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { useEcosystem, type Tab } from './useEcosystem';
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
  const descriptions = {
    mcp: l('connections', '管理 MCP 连接。已有地址、参数与密钥不会返回页面，编辑时请重新填写连接。', 'Manage MCP connections. Re-enter transport details to replace a connection. Stored addresses, arguments and secrets stay private.'),
    agents: l('agentLibrary', '管理全局代理提示词，可复制到对话中使用。', 'Manage global agent prompts and copy them into chats.'),
    skills: l('skillFiles', '管理 SKILL.md。删除仅将声明文件移到回收站，保留附属文件。', 'Manage SKILL.md files. Delete moves only the declaration to the trash.'),
    prompts: l('promptLibrary', '按渠道与范围管理提示词，复制后可粘贴到对话中。', 'Organize prompts by provider and scope, then copy them into chats.'),
  };
  return <section className="ccgui-eco">
    <h2>{t('settings.' + tab)}</h2>
    <p>{descriptions[tab]}</p>
    {tab !== 'agents' && <div className="eco-tabs">
      {['claude', 'codex'].map(id => <button key={id} disabled={locked} aria-pressed={id === engine}
        onClick={() => { setEngine(id); setScope('global'); }}>{id === 'claude' ? 'Claude' : 'Codex'}</button>)}
    </div>}
    {scoped && <div className="eco-tabs">
      {['global', 'project'].map(id => <button disabled={locked} key={id} aria-pressed={id === scope}
        onClick={() => setScope(id)}>{id === 'global' ? l('global', '全局', 'Global') : l('project', '当前项目', 'Project')}</button>)}
    </div>}
    <Catalog key={engine + scope} {...{ tab, engine, scope, setLocked }} />
  </section>;
}

function errorText(code: string, l: ReturnType<typeof useLabels>) {
  switch (code) {
    case 'conflict': return l(code, '配置已变更或名称重复，请复制草稿，关闭编辑后刷新。', 'Configuration changed or name already exists. Copy your draft, close the editor and refresh.');
    case 'cancelled': return l(code, '已取消或确认超时。', 'Cancelled or confirmation expired.');
    case 'unauthorized': return l(code, '请先在供应商设置中授权 Codex 本地配置。', 'Authorize local Codex configuration in Providers first.');
    case 'untrusted': return l(code, '请打开受信任的本地工作区。', 'Open a trusted local workspace.');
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
    <button type="button" disabled={reading} onClick={() => input.current?.click()}>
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
  return <fieldset className="eco-item" disabled={busy}>
    <label>{l('name', '名称', 'Name')}
      <input value={draft.name} disabled={identifier && !!draft.id}
        placeholder={identifier ? 'example-name' : undefined}
        maxLength={identifier ? 80 : tab === 'agents' ? 20 : 30}
        onChange={e => setDraft({ ...draft, name: e.target.value })} /></label>
    {connection && <p>{l('transport', '仅支持无凭据的 stdio 或 HTTP 连接。确认前请检查命令和地址。', 'Use credential-free stdio or HTTP. Review commands and addresses before confirming.')}{' '}
      <code>{transport}</code> / <code>{'{"url":"https://example.org/mcp"}'}</code></p>}
    <label>{connection ? 'JSON' : tab === 'skills' ? 'SKILL.md' : l('body', '提示词', 'Prompt')}
      <textarea placeholder={tab === 'skills' ? skill : connection ? transport : undefined} rows={10} value={draft.body} spellCheck={false}
        maxLength={connection ? 8192 : 100000} onChange={e => setDraft({ ...draft, body: e.target.value })} /></label>
    <div className="eco-actions">
      {!draft.body.trim() && <ImportText {...{ lib, tab }} />}
      <button className="eco-primary" disabled={!version || !draft.name.trim() || !draft.body.trim()}
        onClick={() => request(draft.id ? 'edit' : 'add', draft)}>{l('save', '保存', 'Save')}</button>
      <button onClick={close}>{l('close', '取消', 'Cancel')}</button>
    </div>
  </fieldset>;
}

function Catalog({ tab, engine, scope, setLocked }: { tab: Tab; engine: string; scope: string; setLocked: (locked: boolean) => void }) {
  const l = useLabels();
  const lib = useEcosystem(tab, engine, scope);
  const { rows, online, market, setMarket, draft, setDraft, error, setError, busy, request, version } = lib;
  const [query, setQuery] = useState('');
  const [copied, setCopied] = useState('');
  useEffect(() => setLocked(!!draft || busy), [draft, busy, setLocked]);
  const edit = (name: string, body: string, id?: string) => {
    setDraft({ id, name, body });
    setMarket([]);
    setLocked(true);
  };
  const close = () => { setLocked(false); setDraft(undefined); setError(''); };
  const ext = tab === 'skills' || tab === 'mcp';
  const visible = rows.filter(row => row.name.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    {!draft && <div className="eco-actions">
      <button disabled={busy} onClick={() => request('list')}>{l('refresh', '刷新', 'Refresh')}</button>
      <button disabled={busy || !version} className="eco-primary"
        onClick={() => edit('', '')}>+ {l('add', '添加', 'Add')}</button>
      {tab === 'mcp' && <button disabled={busy || !version} onClick={() => market.length ? setMarket([]) : request('market')}>
        {l('market', '内置市场', 'Marketplace')}</button>}
      {ext && online && <button onClick={() => sendBridgeEvent('open_browser_external', marketURL[tab])}>
        {l('browse', '浏览在线市场 ↗', 'Browse online ↗')}</button>}
    </div>}
    {ext && !online && version && <p>{l('offline', '离线模式下不访问在线市场。可手动添加已核实的本地声明。', 'Online browsing is disabled offline. Add a reviewed local declaration manually.')}</p>}
    {!!market.length && <div className="eco-item">
      <p>{l('preview', '选择模板预览本地命令。请核实来源和包名，保存后客户端可能下载并执行。', 'Preview a command. Verify package names and sources. Clients may download and run saved commands.')}</p>
      <div className="eco-actions">{market.map(row =>
        <button key={row.id} disabled={busy} onClick={() => edit(row.name, row.body ?? '')}>{row.name}</button>)}</div>
    </div>}
    {error && <p role="alert">{errorText(error, l)}</p>}
    {busy && <p role="status">{l('waiting', '等待宿主确认…', 'Waiting for host…')}</p>}
    {draft ? <Editor lib={lib} tab={tab} close={close} /> : <>
      {!!rows.length && <input type="search" value={query} placeholder={l('filter', '按名称搜索', 'Search by name')}
        onChange={e => setQuery(e.target.value)} />}
      {!visible.length && !!version && <p>{l('empty', '此范围没有匹配的条目', 'No matching entries in this scope')}</p>}
      {visible.map(row => <fieldset disabled={busy || !version} key={row.id} className="eco-item">
        <strong>{row.name}</strong>
        {row.body && !ext && <p>{row.body.length > 90 ? row.body.slice(0, 90) + '…' : row.body}</p>}
        {row.editable === false && <p>{l('custom', '包含自定义配置，仅允许切换状态。', 'Custom configuration. Only the enabled state can be changed.')}</p>}
        <div className="eco-actions">
          {row.enabled !== undefined && <button role="switch" aria-checked={row.enabled} disabled={row.toggleable === false}
            onClick={() => request('toggle', { id: row.id, enabled: !row.enabled })}>
            {row.enabled ? l('on', '已启用', 'Enabled') : l('off', '已停用', 'Disabled')}</button>}
          {row.body && <button onClick={async () => {
            try { await navigator.clipboard.writeText(row.body ?? ''); setCopied(row.id); }
            catch { setError('copy'); }
          }}>{copied === row.id ? l('copied', '已复制', 'Copied') : l('copy', '复制', 'Copy')}</button>}
          {row.editable !== false && <button onClick={() => edit(row.name, row.body ?? '', row.id)}>{l('edit', '编辑', 'Edit')}</button>}
          {row.removable !== false && <button className="eco-delete" onClick={() => request('delete', { id: row.id })}>
            {l('delete', '删除', 'Delete')}</button>}
        </div>
      </fieldset>)}
    </>}
  </>;
}
