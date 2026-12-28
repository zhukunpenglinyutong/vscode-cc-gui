import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { validCliModel } from '../src/cli/cliTools';
import { STORAGE_KEYS, type CodexCustomModel } from '../webview/src/types/provider';
import type { Engine } from '../webview/src/components/settings/useProviderBackup';
import { usePluginModels } from '../webview/src/components/settings/hooks/usePluginModels';
import CustomModelDialog from '../webview/src/components/settings/CustomModelDialog';
import tabs from '../webview/src/components/settings/ProviderTabSection/style.module.less';

export default function PluginModels({ engine, onClose }: { engine: Engine; onClose?: () => void }) {
  const { t, i18n } = useTranslation();
  const key = engine === 'claude' ? STORAGE_KEYS.CLAUDE_CUSTOM_MODELS : STORAGE_KEYS.CODEX_CUSTOM_MODELS;
  const { models, source, reload, updateModels } = usePluginModels(key);
  const [dialog, setDialog] = useState<{ source?: string | null } | undefined>(() => onClose ? { source } : undefined);
  const [error, setError] = useState('');
  const zh = i18n.language.startsWith('zh');

  function save(next: CodexCustomModel[]) {
    if (next.some(model => engine === 'codex' ? !validCliModel(model.id) : /\s/.test(model.id))) {
      setError(t('vscode.providers.modelId', { defaultValue: zh
        ? '请检查模型 ID，不能包含空格。Codex 模型 ID 不能以 - 开头或以 [1m] 结尾。'
        : 'Use a model ID without spaces. Codex IDs cannot start with - or end in [1m].' }));
      return false;
    }
    if (!dialog || dialog.source !== source || !updateModels(next)) {
      setError(t('vscode.providers.modelsChanged', { defaultValue: zh
        ? '模型列表已变化或无法保存。请检查本地存储，重新打开后核对。'
        : 'Models changed or could not be saved. Check local storage and reopen to review.' }));
      return false;
    }
    setDialog({ source: JSON.stringify(next) });
    setError('');
    return true;
  }

  return <>
    {!onClose && <button type="button" className={tabs.pluginModelsRow + ' ccgui-models-row'} lang={i18n.language}
      aria-label={t('settings.pluginModels.manage')} onClick={() => { setError(''); setDialog({ source: reload() }); }}>
      <span className="codicon codicon-symbol-misc" aria-hidden="true" />
      <span className={tabs.pluginModelsLabel}>{t('settings.pluginModels.title')}</span>
      {models.length > 0 && <span className={tabs.pluginModelsBadge}>{models.length}</span>}
      <span className="codicon codicon-chevron-right" aria-hidden="true" />
      <span className={tabs.pluginModelsManageBtn + ' ccgui-models-action'}>{t('settings.pluginModels.manage')}</span>
    </button>}
    {dialog && <CustomModelDialog isOpen models={models} onModelsChange={save}
      initialAddMode={!!onClose} onClose={onClose ?? (() => setDialog(undefined))}
      contextWindowEnabled={engine === 'codex'} saveError={error}
      localMetadataHint={t('vscode.providers.metadataHint', { defaultValue: zh
        ? '选填，仅保存在本地，不改变 CLI 或用量统计。'
        : 'Optional local note. Does not change the CLI or usage statistics.' })}
      description={t('vscode.providers.modelsDescription', { defaultValue: zh
        ? '模型保存在本地，显示在对应渠道的聊天模型列表中。'
        : 'Models are saved locally for this provider’s chat picker.' })} />}
  </>;
}
