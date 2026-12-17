import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppSettingsOverlayProps } from '../webview/src/components/AppSettingsOverlay';
import PermissionsSection from '../webview/src/components/settings/PermissionsSection';
import permissions from '../webview/src/components/settings/PermissionsSection/style.module.less';
import OtherSettingsSection from '../webview/src/components/settings/OtherSettingsSection';
import PromptEnhancerSection from '../webview/src/components/settings/PromptEnhancerSection';
import CommitSection from '../webview/src/components/settings/CommitSection';
import { codexRequiresManualFileReview } from '../webview/src/hooks/modelProviderStateHelpers';
import { isHistoryCompletionEnabled, HISTORY_ENABLED_KEY } from '../webview/src/components/ChatInputBox/hooks/inputHistoryStorage';
import CommunitySection from '../webview/src/components/settings/CommunitySection';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import { buildCommitPrompt } from '../src/commitMessageHelpers';
import { useAdvancedSettings, ruleKeys, type AdvancedTab } from './useAdvancedSettings';
import './advancedSettings.css';

type Tab = AdvancedTab | 'other' | 'community';

function useLabels() {
  const {t,i18n} = useTranslation();
  return (key:string,zh:string,en:string) => t('vscode.advanced.'+key,{defaultValue:i18n.language.startsWith('zh') ? zh : en});
}

export default function AdvancedSettings({ tab,...props }: AppSettingsOverlayProps & {tab:Tab}) {
  const {t} = useTranslation();
  const label = useLabels();
  if (tab === 'community') return <Community />;
  if (tab === 'other') return <Other />;
  if (tab === 'permissions' && props.currentProvider === 'codex') {
    const desired = props.codexSandboxSelection ?? 'read-only';
    const suggest = codexRequiresManualFileReview(props.codexPermissionMode);
    return <div className="ccgui-sandbox"><PermissionsSection codexSandboxMode={desired} codexSandboxSource={props.codexSandboxSource}
      codexSandboxDesired={suggest ? 'read-only' : desired} codexSandboxEffective={props.codexSandboxEffective}
      codexSuggestModeEnforced={suggest} onCodexSandboxModeChange={mode=>props.onCodexSandboxSelectionChange?.(mode)} /></div>;
  }
  if (tab === 'permissions' && props.currentProvider !== 'claude') return <section className={permissions.configSection}>
    <h3 className={permissions.sectionTitle}>{t('settings.permissions')}</h3>
    <p className={permissions.sectionDesc}>{props.currentProvider} · {label('cli','请在会话输入栏选择该渠道提供的权限模式，或在其原生 CLI 中配置。','Use the permission modes in the chat toolbar or configure the native CLI.')}</p>
  </section>;
  return <Editor key={tab} tab={tab} />;
}

function PermissionRules({ record, draft, edit, busy, send }: ReturnType<typeof useAdvancedSettings>) {
  const { t } = useTranslation();
  const label = useLabels();
  const rules = {
    allow: { title: label('allow', '允许', 'Allow'), icon: 'check' },
    ask: { title: label('ask', '每次询问', 'Ask'), icon: 'question' },
    deny: { title: label('deny', '拒绝', 'Deny'), icon: 'circle-slash' },
  };
  return <div className={permissions.configSection}>
    <h3 className={permissions.sectionTitle}>{t('settings.permissions')}</h3>
    <p className={permissions.sectionDesc}>{label('rules',
      'Claude Code 的用户级 settings.json 适用于所有项目。每行一条规则，例如 Read 或 Bash(git status)。',
      'Rules in the Claude Code user settings.json apply to all projects. Enter one per line, e.g. Read or Bash(git status).')}</p>
    {record && ruleKeys.map(key => <div className={permissions.panel + ' ccgui-rule'} key={key}>
      <div className={permissions.panelHeader}>
        <span className={'codicon codicon-' + rules[key].icon} aria-hidden="true" />
        <label htmlFor={'rule-' + key}>{rules[key].title}</label>
        {rules[key].title.toLowerCase() !== key && <code>{key}</code>}
        <button type="button" disabled={!!busy || draft[key] === record.fields[key]}
          onClick={() => send(key, draft[key]?.split('\n').map(rule => rule.trim()).filter(Boolean))}>
          {t('common.save')}
        </button>
      </div>
      <textarea id={'rule-' + key} rows={3} spellCheck={false} value={draft[key] ?? ''}
        onChange={e => edit(key, e.target.value)} />
    </div>)}
  </div>;
}

function Editor({ tab }: {tab:AdvancedTab}) {
  const { t } = useTranslation();
  const label = useLabels();
  const state = useAdvancedSettings(tab);
  const {record,draft,edit,busy,error,saved,send} = state;
  const messages:Record<string,string> = {
    conflict:label('conflict','配置已变更，请刷新并核对草稿。','Settings changed. Refresh and check your draft.'),
    untrusted:label('trust','请先确认当前工作区可信。','Confirm workspace trust before continuing.'),
    cancelled:label('cancel','已取消，原配置保持不变。','Cancelled. Original settings were kept.'),
    timeout:label('timeout','未收到确认，请刷新核对保存结果。','No confirmation. Refresh to verify the result.'),
  };
  return <section className="ccgui-advanced" data-tab={tab} aria-busy={!!busy}>
    {error && <p role="alert">{messages[error] ?? label('invalid','无法确认更改，请检查格式、文件权限和未保存编辑。','Check the format, file permissions and unsaved edits.')}
      <button type="button" disabled={!!busy} onClick={()=>send('read')}>{t('chat.refresh')}</button></p>}
    {saved && <p role="status">{label('saved','已保存','Saved')}</p>}
    {tab !== 'permissions' && <p className="ccgui-note">{label('local','此预览版可保存模型设置和预览模板。AI 生成命令尚未开放。','This preview saves model settings and previews templates. AI generation commands are unavailable.')}</p>}
    <div inert={!!busy || !!error}>
      {tab === 'permissions' && <PermissionRules {...state} />}
      {record?.config && tab === 'commit' && <>
        <CommitSection commitAiConfig={record.config} onCommitAiProviderChange={id=>send('provider',id)}
          onCommitAiResetToDefault={()=>send('provider',null)} onCommitAiModelChange={id=>send('model',id)}
          commitPrompt={draft.global ?? ''} projectCommitPrompt={draft.project ?? ''}
          onCommitPromptChange={value=>edit('global',value)} onProjectCommitPromptChange={value=>edit('project',value)}
          onSaveCommitPrompt={()=>send('global',draft.global)} onSaveProjectCommitPrompt={()=>send('project',draft.project)}
          savingCommitPrompt={busy==='global'} savingProjectCommitPrompt={busy==='project'} />
        <details><summary>{label('preview','预览提交提示词（示例差异）','Preview prompt with a sample diff')}</summary>
          <pre>{buildCommitPrompt('- const n = 0;\n+ const n = 1;',draft.global,draft.project)}</pre></details>
      </>}
      {record?.config && tab === 'promptEnhancer' && <PromptEnhancerSection promptEnhancerConfig={record.config}
        onPromptEnhancerProviderChange={id=>send('provider',id)} onPromptEnhancerResetToDefault={()=>send('provider',null)}
        onPromptEnhancerModelChange={id=>send('model',id)} />}
    </div>
  </section>;
}

function Other() {
  const label = useLabels();
  const [enabled,setEnabled] = useState(isHistoryCompletionEnabled);
  const [failed,setFailed] = useState(false);
  function save(value:boolean) {
    try {
      localStorage.setItem(HISTORY_ENABLED_KEY,String(value));
      window.dispatchEvent(new CustomEvent('historyCompletionChanged',{detail:{enabled:value}}));
      setEnabled(value);
      setFailed(false);
    } catch { setFailed(true); }
  }
  return <section>
    <OtherSettingsSection historyCompletionEnabled={enabled}
      onHistoryCompletionEnabledChange={save} showHistoryManagement={false} />
    {failed && <p role="alert">{label('storage','保存失败，请检查本地存储。','Check local storage and retry.')}</p>}
  </section>;
}

function Community() {
  const { addToast } = useUIState();
  const label = useLabels();
  return <CommunitySection addToast={addToast} project={{
    repository: 'https://github.com/zhukunpenglinyutong/vscode-cc-gui',
    issuesLabel: label('issues', '反馈问题', 'Report an issue'),
  }} />;
}
