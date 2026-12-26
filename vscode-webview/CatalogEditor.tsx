import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import controls from '../webview/src/components/settings/HooksSettingsSection/style.module.less';
import { useEcosystem, type Tab } from './useEcosystem';

const transport = '{"command":"example","args":[]}';
const skill = '---\nname: example\ndescription: Describe when to use this skill\n---\n';
const marketURL = { skills: 'https://skills.sh/', mcp: 'https://registry.modelcontextprotocol.io/' };

export function useLabels() {
  const { t, i18n } = useTranslation();
  return (key: string, zh: string, en: string) => t('vscode.ecosystem.' + key,
    { defaultValue: i18n?.language?.startsWith('zh') ? zh : en });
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

export type Library = ReturnType<typeof useEcosystem>;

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

export function Editor({ lib, tab, close }: { lib: Library; tab: Tab; close: () => void }) {
  const l = useLabels();
  const { draft, setDraft, busy, versionFor, request } = lib;
  if (!draft) return null;
  const connection = tab === 'mcp';
  const identifier = connection || tab === 'skills';
  return <fieldset className="eco-editor" disabled={busy}>
    {identifier && <div className="eco-scope">
      {connection && !draft.id && lib.combined
        ? (['global', 'project'] as const).map(scope => <button key={scope} type="button"
            disabled={!versionFor(scope)} aria-pressed={draft.scope === scope} onClick={() => setDraft({ ...draft, scope })}>
            {scope === 'project' ? l('project', '当前项目', 'Project') : l('global', '全局', 'Global')}
          </button>)
        : draft.scope === 'project' ? l('project', '当前项目', 'Project') : l('global', '全局', 'Global')}
    </div>}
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
      <button className={controls.primaryButton} disabled={!versionFor(draft.scope) || !draft.name.trim() || !draft.body.trim()}
        onClick={() => request(draft.id ? 'edit' : 'add', draft, draft.scope)}>{l('save', '保存', 'Save')}</button>
      <button className={controls.secondaryButton} onClick={close}>{l('close', '取消', 'Cancel')}</button>
    </div>
  </fieldset>;
}

export function Feedback({ lib }: { lib: Library }) {
  const { t } = useTranslation();
  const l = useLabels();
  return <>
    {lib.refreshed && <p role="status">{t('skills.refreshed')}</p>}
    {lib.error && <p role="alert">{errorText(lib.error, l)}</p>}
    {lib.busy && <p role="status">{l('waiting', '等待宿主确认…', 'Waiting for host…')}</p>}
  </>;
}

export function browseActions(tab: 'skills' | 'mcp', lib: Library, l: ReturnType<typeof useLabels>) {
  return lib.online ? [{
    label: l('browse', '浏览在线市场', 'Browse online'),
    icon: <span aria-hidden="true" className="codicon codicon-link-external" />,
    run: () => sendBridgeEvent('open_browser_external', marketURL[tab]),
  }] : [];
}

export function CatalogDraft({ lib, tab }: { lib: Library; tab: 'skills' | 'mcp' }) {
  const l = useLabels();
  const close = () => { lib.setDraft(undefined); lib.setMarket([]); lib.setError(''); };
  return <div className="catalog-draft">
    <Feedback lib={lib} />
    {lib.draft ? <Editor {...{ tab, lib, close }} /> : <div className="eco-editor">
      <p>{l('preview', '选择模板预览本地命令。请核实来源和包名，保存后客户端可能下载并执行。', 'Preview a command. Verify package names and sources. Clients may download and run saved commands.')}</p>
      <div className="eco-actions">{lib.market.map(row =>
        <button className={controls.secondaryButton} key={row.id} disabled={lib.busy}
          onClick={() => {
            lib.setDraft({ name: row.name, body: row.body ?? '', scope: lib.version ? 'global' : 'project' });
            lib.setMarket([]);
          }}>{row.name}</button>)}</div>
      <button className={controls.secondaryButton} onClick={close}>{l('close', '取消', 'Cancel')}</button>
    </div>}
  </div>;
}
