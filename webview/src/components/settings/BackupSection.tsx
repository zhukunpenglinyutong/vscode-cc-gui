import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useProviderBackup, type Engine } from './useProviderBackup';
import '../../../../vscode-webview/providerBackup.css';

const backup = 'settings.provider.backup.';
const dialog = 'settings.provider.importDialog.';

export function BackupActions({ engine }: { engine: Engine }) {
  const { t, i18n } = useTranslation();
  const { busy, result, start } = useProviderBackup(engine);
  const [indices, setIndices] = useState<number[]>([]);
  const extra = (key: string, zh: string, en: string) => t('vscode.backup.' + key, {
    defaultValue: i18n.language.startsWith('zh') ? zh : en,
  });
  const statuses = {
    new: t(dialog + 'statusNew'),
    conflict: extra('conflict', '冲突，保留原项并另存', 'Conflict, keep both'),
    duplicate: extra('duplicate', '重复，已跳过', 'Duplicate, skipped'),
    invalid: extra('invalid', '无效，已跳过', 'Invalid, skipped'),
  };
  const preview = result && 'preview' in result ? result.preview : undefined;
  function failure(key: string) {
    switch (key) {
      case 'changed': return extra(key, '文件已更改或预览过期，请重新预览。', 'File changed or preview expired. Preview again.');
      case 'exists': return extra(key, '文件已存在，请另选新文件名。', 'File already exists. Choose a new file name.');
      case 'liveDatabase': return extra(key, '请先关闭 cc-switch，再选择数据库。', 'Close cc-switch before selecting the database.');
      case 'untrusted': return extra(key, '请仅在受信任的工作区导入或导出。', 'Import or export in a trusted workspace.');
      case 'cancelled': return extra(key, '操作已取消。', 'Cancelled.');
      default: return t(backup + key);
    }
  }
  function select(action: 'select' | 'choose' | 'default' | 'export') {
    setIndices([]);
    start(action);
  }

  return <div aria-busy={busy}>
    <p>{t(backup + 'scope')}</p>
    <div className="backup-commands">
      <button disabled={busy} onClick={() => select('select')}>{t(backup + 'importFile')}</button>
      <button disabled={busy} onClick={() => select('export')}>{t(backup + 'exportTitle', { engine })}</button>
      {engine === 'codex' && <>
        <button disabled={busy} onClick={() => select('choose')}>{t('settings.provider.importFromCcSwitchFile')}</button>
        <button disabled={busy} onClick={() => select('default')}>{t('settings.provider.importFromCcSwitch')}</button>
      </>}
    </div>
    <p>{t(backup + 'passwordHint')}</p>
    {busy && <p role="status">{t(backup + 'working')}</p>}
    {result && 'error' in result && <p role="alert">{failure(result.error)}</p>}
    {result && 'imported' in result && <p role="status">
      {extra('added', '已新增', 'Added')} {result.imported} · {extra('skipped', '已跳过', 'Skipped')} {result.skipped}
    </p>}
    {result && 'exported' in result && <p role="status">
      {result.skipped ? t(backup + 'exportPartial', result) : t(backup + 'exportSuccess')}
    </p>}
    {preview && <>
      <h4><bdi>{preview.fileName}</bdi></h4>
      <p>{t(backup + 'mergeHint')}</p>
      <div className="backup-rows">
        {preview.rows.map(({ name, status }, index) => <label key={index}>
          <input type="checkbox" checked={indices.includes(index)} disabled={status === 'duplicate' || status === 'invalid'}
            onChange={() => setIndices(current => current.includes(index)
              ? current.filter(i => i !== index) : [...current, index])} />
          <span><bdi>{name || '#' + (index + 1)}</bdi> · {statuses[status]}</span>
        </label>)}
      </div>
      <div className="backup-commands">
        <button onClick={() => setIndices(preview.rows.flatMap((row, index) => row.status === 'new' ? [index] : []))}>
          {extra('selectNew', '全选新增项', 'Select new entries')}
        </button>
        <button disabled={!indices.length} onClick={() => start('import', preview, indices)}>
          {t(dialog + 'confirmImport')} ({indices.length})
        </button>
      </div>
    </>}
  </div>;
}

export default function BackupSection() {
  const [engine, setEngine] = useState<Engine>('claude');
  return <section className="ccgui-backups">
    <div className="backup-commands">
      <button aria-pressed={engine === 'claude'} onClick={() => setEngine('claude')}>Claude Code</button>
      <button aria-pressed={engine === 'codex'} onClick={() => setEngine('codex')}>Codex</button>
    </div>
    <BackupActions key={engine} engine={engine} />
  </section>;
}
