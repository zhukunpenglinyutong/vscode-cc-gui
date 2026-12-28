import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import type { AppSettingsOverlayProps } from '../webview/src/components/AppSettingsOverlay';
import BasicConfigSection from '../webview/src/components/settings/BasicConfigSection';
import { useSettingsThemeSync } from '../webview/src/components/settings/hooks/useSettingsThemeSync';
import { useSettingsBasicActions } from '../webview/src/components/settings/hooks/useSettingsBasicActions';
import { setNewSessionConfirmEnabled } from '../webview/src/utils/skipNewSessionConfirm';
import { ToggleSetting } from '../webview/src/components/settings/preview/SettingRow';
import { NotificationChoices } from './NotificationChoices';
import { useBasicSettings } from './useBasicSettings';
import './basicSettings.css';

export default function BasicSettings({ currentProvider }: AppSettingsOverlayProps) {
  const { t, i18n } = useTranslation();
  const theme = useSettingsThemeSync();
  const local = useSettingsBasicActions({ currentProvider });
  const { values, path, change, send, error, busy, nodeVersion } = useBasicSettings();
  const label = (key: string, zh: string, en: string) =>
    t('vscode.basic.' + key, { defaultValue: i18n.language.startsWith('zh') ? zh : en });
  const ideTheme = values?.ideTheme;
  const { setIdeTheme } = theme;
  useEffect(() => { if (ideTheme) setIdeTheme(ideTheme); }, [ideTheme, setIdeTheme]);

  return <div className="ccgui-basic">
    {error && <div role="alert" className="ccgui-basic-error">
      {error === 'untrusted' ? label('untrusted', '请先在 VS Code 中确认工作区可信。', 'Confirm workspace trust in VS Code.')
        : error === 'conflict' ? label('conflict', '配置有变更，请刷新后核对草稿。', 'Settings changed. Refresh and review your draft.')
        : error === 'cancelled' ? label('cancel', '已取消，或设置值无效。请刷新后重试。', 'Cancelled or invalid setting. Refresh and try again.')
        : label('failed', '无法确认设置。请检查路径、权限和文件类型后刷新。', 'Cannot verify settings. Check paths, permissions and file type, then refresh.')}
      <button type="button" onClick={() => send('read')}>{t('chat.refresh')}</button>
    </div>}
    <div aria-busy={!!busy} inert={!!busy || !!error || !values}>
      <BasicConfigSection
        theme={theme.themePreference} onThemeChange={theme.setThemePreference}
        fontSizeLevel={theme.fontSizeLevel} onFontSizeLevelChange={theme.setFontSizeLevel}
        chatBgColor={theme.chatBgColor} onChatBgColorChange={theme.setChatBgColor}
        userMsgColor={theme.userMsgColor} onUserMsgColorChange={theme.setUserMsgColor}
        chatBarColor={theme.chatBarColor} onChatBarColorChange={theme.setChatBarColor}
        diffTheme={theme.diffTheme} onDiffThemeChange={theme.setDiffTheme}
        onLanguageChange={value => send('language', value)}
        editorFontConfig={values?.editorFontConfig}
        uiFontConfig={values?.uiFontConfig} codeFontConfig={values?.codeFontConfig}
        onUiFontSelectionChange={value => { if (value === 'followEditor') send('uiFont', ''); }}
        onCodeFontSelectionChange={value => { if (value === 'followEditor') send('codeFont', ''); }}
        onSaveUiFontCustomPath={value => send('uiFont', value)}
        onSaveCodeFontCustomPath={value => send('codeFont', value)}
        onBrowseUiFontFile={() => send('uiFont', null)}
        onBrowseCodeFontFile={() => send('codeFont', null)}
        sendShortcut={values?.sendShortcut} onSendShortcutChange={value => send('sendShortcut', value)}
        streamingEnabled={values?.streamingEnabled} onStreamingEnabledChange={value => send('streamingEnabled', value)}
        autoOpenFileEnabled={values?.autoOpenFileEnabled} onAutoOpenFileEnabledChange={value => send('autoOpenFileEnabled', value)}
        loadHistoryOnStartup={values?.loadHistoryOnStartup} onLoadHistoryOnStartupChange={value => send('loadHistoryOnStartup', value)}
        historyLoadTimeoutSeconds={values?.historyLoadTimeoutSeconds}
        onHistoryLoadTimeoutChange={value => send('historyLoadTimeoutSeconds', value)}
        permissionDialogTimeoutSeconds={values?.permissionDialogTimeoutSeconds}
        onPermissionDialogTimeoutChange={value => send('permissionDialogTimeoutSeconds', value)}
        statusBarWidgetEnabled={values?.statusBarWidgetEnabled}
        onStatusBarWidgetEnabledChange={value => send('statusBarWidgetEnabled', value)}
        commitGenerationEnabled={values?.commitGenerationEnabled}
        onCommitGenerationEnabledChange={value => send('commitGenerationEnabled', value)}
        sessionGitRepositoryMatchingEnabled={values?.sessionGitRepositoryMatchingEnabled}
        onSessionGitRepositoryMatchingEnabledChange={value => send('sessionGitRepositoryMatchingEnabled', value)}
        toolActivityExpandedByDefault={local.toolActivityExpandedByDefault}
        onToolActivityExpandedByDefaultChange={local.handleToolActivityExpandedByDefaultChange}
        diffExpandedByDefault={local.diffExpandedByDefault} onDiffExpandedByDefaultChange={local.setDiffExpandedByDefault}
        bashGroupCollapsedByDefault={local.bashGroupCollapsedByDefault}
        onBashGroupCollapsedByDefaultChange={local.handleBashGroupCollapsedByDefaultChange}
        editGroupCollapsedByDefault={local.editGroupCollapsedByDefault}
        onEditGroupCollapsedByDefaultChange={local.handleEditGroupCollapsedByDefaultChange}
        newSessionConfirmEnabled={!local.skipNewSessionConfirm} onNewSessionConfirmEnabledChange={setNewSessionConfirmEnabled}
        detailedOutputEnabled={local.detailedOutputEnabled} onDetailedOutputEnabledChange={local.handleDetailedOutputEnabledChange}
        notifications={<NotificationChoices />}
        selectionToolbar={<ToggleSetting id="selectionToolbar" checked={values?.selectionActionsEnabled === true}
          disabled={!!busy || values?.selectionActionsEnabled == null} onChange={value => send('selectionActionsEnabled', value)} />}
        environmentHint={label('environment',
          '请使用工作区外可信的绝对路径。留空恢复默认值。保存后重新加载窗口并新建对话。工作目录由当前会话决定。',
          'Use trusted absolute paths outside the workspace. Clear to reset. Reload the window and start a new chat after saving. The session determines the working directory.')}
        nodePath={path('nodePath')} nodeVersion={nodeVersion} minNodeVersion={values?.minNodeVersion}
        onNodePathChange={change('nodePath')} savingNodePath={busy === 'nodePath'}
        onSaveNodePath={() => send('nodePath', path('nodePath'))}
        claudeCliPath={path('claudeCliPath')} onClaudeCliPathChange={change('claudeCliPath')}
        savingClaudeCliPath={busy === 'claudeCliPath'} onSaveClaudeCliPath={() => send('claudeCliPath', path('claudeCliPath'))}
        claudeConfigDir={path('claudeConfigDir')} onClaudeConfigDirChange={change('claudeConfigDir')}
        savingClaudeConfigDir={busy === 'claudeConfigDir'}
        onSaveClaudeConfigDir={() => send('claudeConfigDir', path('claudeConfigDir'))}
        workingDirectory={values?.workingDirectory}
      />
    </div>
  </div>;
}
