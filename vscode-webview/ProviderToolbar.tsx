import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styles from '../webview/src/components/settings/ProviderList/style.module.less';
import type { Engine, useProviderBackup } from '../webview/src/components/settings/useProviderBackup';

interface Props {
  engine: Engine;
  disabled: boolean;
  canAdd: boolean;
  onRefresh: () => void;
  onAdd: () => void;
  transfer: ReturnType<typeof useProviderBackup>;
}

function ImportMenu({ engine, disabled, transfer }: Pick<Props, 'engine' | 'disabled' | 'transfer'>) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function closeOutside(event: Event) {
      if (event.target instanceof Node && !wrapper.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('pointerdown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('pointerdown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [open]);
  useEffect(() => { if (disabled) setOpen(false); }, [disabled]);

  function item(action: 'select' | 'default' | 'choose', label: string) {
    return <button type="button" className={styles.importMenuItem} onClick={() => {
      setOpen(false);
      transfer.start(action);
    }}>
      <span aria-hidden="true" className={action === 'default' ? 'codicon codicon-arrow-swap' : 'codicon codicon-file'} />
      {label}
    </button>;
  }

  return <div ref={wrapper} onKeyDown={event => {
    if (open && event.key === 'Escape') {
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }
  }}>
    <button type="button" className={styles.btnSecondary} disabled={disabled}
      ref={trigger} aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="codicon codicon-cloud-download" aria-hidden="true" />{t('settings.provider.import')}
    </button>
    {open && <div className={styles.importMenu + ' ccgui-import-options'}>
      {item('select', t('settings.provider.backup.importFile'))}
      {engine === 'codex' && <>
        {item('default', t('settings.provider.importFromCcSwitch'))}
        {item('choose', t('settings.provider.importFromCcSwitchFile'))}
      </>}
    </div>}
  </div>;
}

export default function ProviderToolbar({ engine, disabled, canAdd, onRefresh, onAdd, transfer }: Props) {
  const { t, i18n } = useTranslation();
  const [help, setHelp] = useState(false);
  const zh = i18n.language.startsWith('zh');
  const global = t('vscode.providers.scope', { defaultValue: zh ? '全局配置说明' : 'Global settings' });
  const refresh = t('chat.refresh');

  return <>
    <div className={styles.header + ' ccgui-provider-toolbar'}>
      <div className="ccgui-provider-title">
        <h4 className={styles.title}>{t('settings.provider.allProviders')}</h4>
        <button type="button" className={styles.nameInfoIcon} title={global} aria-label={global}
          aria-expanded={help} onClick={() => setHelp(!help)}>
          <span className="codicon codicon-info" aria-hidden="true" />
        </button>
        <button type="button" className={styles.nameInfoIcon} title={refresh} aria-label={refresh}
          disabled={disabled} onClick={onRefresh}>
          <span className="codicon codicon-refresh" aria-hidden="true" />
        </button>
      </div>
      <div className={styles.actions + ' ccgui-provider-actions'}>
        <ImportMenu engine={engine} disabled={disabled} transfer={transfer} />
        <button type="button" className={styles.btnSecondary} disabled={disabled}
          title={t('settings.provider.backup.scope')} onClick={() => transfer.start('export')}>
          <span className="codicon codicon-cloud-upload" aria-hidden="true" />{t('settings.provider.backup.export')}
        </button>
        <button type="button" className={styles.btnPrimary} disabled={disabled || !canAdd} onClick={onAdd}>
          <span className="codicon codicon-add" aria-hidden="true" />{t('common.add')}
        </button>
      </div>
    </div>
    {help && <div className="ccgui-provider-help">
      <p>{t('vscode.providers.global', { defaultValue: zh
        ? '此处修改全局配置，也会影响外部 CLI。仅切换当前会话请使用聊天区的供应商菜单。'
        : 'Changes affect global settings and external CLI tools. Use the chat provider menu for the current session only.' })}</p>
      <p>{t('settings.provider.backup.scope')}</p>
      <p>{t('settings.provider.backup.passwordHint')}</p>
    </div>}
  </>;
}
