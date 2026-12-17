import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import SdkActions from '../webview/src/components/settings/DependencySection/SdkActions';
import SdkStatusBadges from '../webview/src/components/settings/DependencySection/SdkStatusBadges';
import SdkVersionField from '../webview/src/components/settings/DependencySection/SdkVersionField';
import { getVersionAction } from '../webview/src/components/settings/DependencySection/versioning';
import styles from '../webview/src/components/settings/DependencySection/style.module.less';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { AutoCheckChoice, CliUpdateControl, CliUpdateNotice } from '../webview/src/components/CliUpdate';
import { useUpdateController } from '../webview/src/components/CliUpdate/CliUpdateProvider';
import { isRecord } from './pageState';

type Action = 'read' | 'install' | 'remove';
interface Snapshot {
  revision: string;
  version: string | null;
  versions: string[];
  offline: boolean;
  busy: boolean;
  backup?: string;
}

const validVersion = (input: unknown) => typeof input === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(input);

function valid(data: unknown): data is Snapshot {
  return isRecord(data) && typeof data.revision === 'string' && !!data.revision
    && (data.version === null || validVersion(data.version))
    && Array.isArray(data.versions) && data.versions.length > 0 && data.versions.every(validVersion)
    && typeof data.offline === 'boolean' && typeof data.busy === 'boolean'
    && (data.backup === undefined || typeof data.backup === 'string' && /^claude-sdk\.backup-[a-f0-9-]{36}$/.test(data.backup));
}

function useManagedSdk() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [selected, setSelected] = useState('');
  const [action, setAction] = useState<Action>();
  const [notice, setNotice] = useState('');
  const pending = useRef<{ requestId: string; timer: number; action: Action } | null>(null);
  const cancel = useCallback(() => {
    const current = pending.current;
    if (!current) return;
    pending.current = null;
    window.clearTimeout(current.timer);
    sendBridgeEvent('managed_sdk', JSON.stringify({ action: 'cancel', target: current.requestId, requestId: crypto.randomUUID() }));
  }, []);

  const send = useCallback((action: Action, revision?: string, version?: string) => {
    if (pending.current) return;
    const requestId = crypto.randomUUID();
    setAction(action);
    setNotice('');
    const timer = window.setTimeout(() => {
      cancel();
      setAction(undefined);
      setSnapshot(undefined);
      if (action === 'read') setNotice('timeout');
      else send('read');
    }, action === 'read' ? 15_000 : 195_000);
    pending.current = { action, timer, requestId };
    if (!sendBridgeEvent('managed_sdk', JSON.stringify({ action, requestId, revision, version }))) {
      cancel();
      setAction(undefined);
      setSnapshot(undefined);
      setNotice('disconnected');
    }
  }, [cancel]);

  useEffect(() => {
    function receive({ data }: MessageEvent<unknown>) {
      const job = pending.current;
      if (!job || !isRecord(data) || data.type !== 'managed_sdk_result' || data.requestId !== job.requestId) return;
      pending.current = null;
      window.clearTimeout(job.timer);
      setAction(undefined);
      if (data.status !== 'success' || !valid(data)) {
        setNotice(typeof data.status === 'string' && data.status !== 'success' ? data.status : 'failed');
        setSnapshot(undefined);
        return;
      }
      setSnapshot(data);
      setSelected(data.versions[0]);
      setNotice(job.action !== 'read' ? 'success' : data.offline ? 'offline' : data.busy ? 'busy' : '');
    }
    function reset() {
      cancel();
      setSnapshot(undefined);
      send('read');
    }
    window.addEventListener('message', receive);
    window.addEventListener('ccgui-binding', reset);
    reset();
    return () => {
      cancel();
      window.removeEventListener('message', receive);
      window.removeEventListener('ccgui-binding', reset);
    };
  }, [send, cancel]);

  const disabled = !!action || !snapshot || snapshot.busy || snapshot.offline;
  function install() {
    if (!disabled && snapshot.versions.includes(selected)) send('install', snapshot.revision, selected);
  }
  function remove() {
    if (!disabled && snapshot.version) send('remove', snapshot.revision);
  }
  return { snapshot, selected, setSelected, notice, disabled, action, install, remove, refresh: () => send('read') };
}

function useSdkLabels() {
  const { t, i18n } = useTranslation();
  const label = (key: string, zh: string, en: string) => t('vscode.sdk.' + key, {
    defaultValue: i18n.language.startsWith('zh') ? zh : en,
  });
  function message(reason: string) {
    switch (reason) {
      case 'success': return label(reason, '操作已完成，请重新加载窗口使变更生效。', 'Done. Reload the window to apply the change.');
      case 'offline': return label(reason, '离线模式仅可查看已安装版本。', 'Offline mode is read-only.');
      case 'untrusted': return label(reason, '请在本机受信任工作区管理 SDK。', 'Use a trusted local workspace.');
      case 'busy': return label(reason, '请先结束任务，再刷新。', 'Finish active tasks and refresh.');
      case 'cancelled': return label(reason, '已取消，请刷新查看当前状态。', 'Cancelled. Refresh to check the current state.');
      case 'changed': return label(reason, '安装目录已发生变化或存在未保存内容。请检查后刷新。', 'Files changed or have unsaved edits. Review them and refresh.');
      case 'unsafe': return label(reason, '无法确认已安装的版本。请检查 ~/.codemoss/dependencies/claude-sdk 中的文件、权限和符号链接，然后刷新。', 'Cannot verify the installed version. Check files, permissions and symbolic links in ~/.codemoss/dependencies/claude-sdk, then refresh.');
      case 'tool': return label(reason, '请先将 Node.js 和 npm 安装到系统标准目录。', 'Install Node.js and npm in a standard location.');
      case 'retained': return label(reason, '目录存在冲突。请检查 dependencies 下的 claude-sdk.backup-* 备份。', 'Directory conflict. Check claude-sdk.backup-* under dependencies.');
      case 'disconnected': return label(reason, '无法连接到 VS Code，请重新打开设置后刷新。', 'Cannot reach VS Code. Reopen settings and refresh.');
      case 'timeout': return label(reason, '等待超时，请刷新查看当前状态。', 'Timed out. Refresh to check the current state.');
      default: return label('failed', '操作失败，请检查网络、npm 和目录权限后刷新。', 'Check the network, npm and directory permissions, then refresh.');
    }
  }
  return { t, label, message };
}

// Keep manual checks reachable even if the full provider catalog cannot be probed.
function CurrentCli() {
  const {t} = useTranslation();
  const controller = useUpdateController();
  if (!controller?.tool) return null;
  return <section className="chat-preferences">
    <h3>{t(controller.tool.nameKey)}</h3>
    <AutoCheckChoice />
    <CliUpdateControl tool={controller.tool} />
    <CliUpdateNotice />
  </section>;
}

export default function ManagedSdk() {
  return <><CurrentCli /><SdkPanel /></>;
}

function SdkPanel() {
  const { t, label, message } = useSdkLabels();
  const { snapshot, selected, setSelected, notice, disabled, action, install, remove, refresh } = useManagedSdk();
  const installedVersion = snapshot?.version ?? undefined;
  const installed = !!installedVersion;
  return <section className={styles.dependencySection} aria-busy={!!action}>
    <h3 className={styles.sectionTitle}>{t('settings.dependency.title')}</h3>
    <p className={styles.sectionDesc}>{t('settings.dependency.description')}</p>
    <div className={styles.sdkList}>
      <div className={styles.sdkCard}>
        <div className={styles.sdkInfo}>
          <div className={styles.sdkName}>
            <span className={'codicon ' + (installed ? 'codicon-check' : 'codicon-package')} />
            <span>{t('settings.dependency.claudeSdkName')}</span>
            <SdkStatusBadges installed={installed} installedVersion={installedVersion} />
            <button type="button" className={styles.retryButton} onClick={refresh} disabled={!!action}>
              <span aria-hidden="true" className="codicon codicon-refresh" /> {t('chat.refresh')}
            </button>
          </div>
          <div className={styles.sdkDescription}>{t('settings.dependency.claudeSdkDescription')}</div>
          {action === 'read' && <p className={styles.sdkNotice} role="status">{t('settings.dependency.loading')}</p>}
          {notice && <p className={styles.sdkNotice} role={snapshot ? 'status' : 'alert'}>{message(notice)} {snapshot?.backup}</p>}
          {snapshot && <div className={styles.versionControls}>
            <div className={styles.versionToolbar}>
              <SdkVersionField selectedVersion={selected} versionOptions={snapshot.versions}
                isVersionLoading={false} isAnyOperationInProgress={disabled}
                targetVersionLabel={t('settings.dependency.targetVersionValue', { version: 'v' + selected })}
                onVersionChange={setSelected} />
              <SdkActions installed={installed} targetVersion={selected}
                action={getVersionAction({ installed, installedVersion, requestedVersion: selected })}
                isInstalling={!installed && action === 'install'} isUpdating={installed && action === 'install'}
                isUninstalling={action === 'remove'} nodeAvailable={null} isAnyOperationInProgress={disabled}
                onInstall={install} onUpdate={install} onUninstall={remove} />
            </div>
            <div className={styles.versionMeta}>
              {label('policy', '仅支持列表中的版本。更换或移除时，旧版会备份到 ~/.codemoss/dependencies 下。',
                'Only listed versions are available. Replaced or removed SDKs are backed up under ~/.codemoss/dependencies.')}
            </div>
          </div>}
        </div>
      </div>
    </div>
    <div className={styles.sdkMigrationNote}>
      <span className="codicon codicon-arrow-right" />
      <div className={styles.migrationBody}>
        <span className={styles.migrationTitle}>{t('settings.dependency.codexMigratedTitle')}</span>
        <span className={styles.migrationDesc}>{t('settings.dependency.codexMigratedDesc')}</span>
      </div>
    </div>
  </section>;
}
