import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isSdkVersion, sdkConfirmationTimeoutMs, sdkDownloadTimeoutMs, type SdkCatalog } from '../src/bridge/managedSdkProtocol';
import SdkRow from '../webview/src/components/settings/DependencySection/SdkRow';
import { SDK_DEFINITIONS } from '../webview/src/components/settings/DependencySection/useDependencySection';
import { compareVersions } from '../webview/src/components/settings/DependencySection/versioning';
import styles from '../webview/src/components/settings/DependencySection/style.module.less';
import { sendBridgeEvent } from '../webview/src/utils/bridge';
import { AutoCheckChoice, CliUpdateControl, CliUpdateNotice } from '../webview/src/components/CliUpdate';
import { useUpdateController } from '../webview/src/components/CliUpdate/CliUpdateProvider';
import { SearchContext } from '../webview/src/components/settings/preview/SearchResults';
import { ProviderModelIcon } from '../webview/src/components/shared/ProviderModelIcon';
import codex from '../webview/src/components/UsageStatistics/logos/codex.svg?inline';
import { isRecord } from './pageState';
import './managedSdk.css';

type Action = 'read' | 'versions' | 'install' | 'remove';
type Job = { requestId: string; timer: number; action: Action; version?: string };
const isWrite = (action: Action) => action === 'install' || action === 'remove';

type Snapshot = SdkCatalog & {
  revision: string;
  version: string | null;
  offline: boolean;
  busy: boolean;
  backup?: string;
};

function validCatalog(data: Record<string, unknown>) {
  if (!Array.isArray(data.versions) || !data.versions.length || !data.versions.every(isSdkVersion)) return false;
  if (data.source === 'remote') {
    return !data.offline && isSdkVersion(data.latestVersion) && data.versions.includes(data.latestVersion)
      && data.error === undefined;
  }
  if (data.latestVersion !== undefined) return false;
  return data.source === 'builtin' ? data.error === undefined
    : data.source === 'fallback' && typeof data.error === 'string';
}

function valid(data: unknown, job: Job): data is Snapshot {
  return isRecord(data) && typeof data.revision === 'string' && !!data.revision
    && (data.version === null || isSdkVersion(data.version))
    && validCatalog(data)
    && (job.action !== 'install' || data.version === job.version)
    && (job.action !== 'remove' || data.version === null)
    && typeof data.offline === 'boolean' && typeof data.busy === 'boolean'
    && (data.backup === undefined || typeof data.backup === 'string' && /^claude-sdk\.backup-[a-f0-9-]{36}$/.test(data.backup));
}

function useManagedSdk() {
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [action, setAction] = useState<Action>();
  const [notice, setNotice] = useState('');
  const pending = useRef<Job | null>(null);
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
    const confirmMs = isWrite(action) ? sdkConfirmationTimeoutMs : 0;
    const downloadMs = action === 'install' ? sdkDownloadTimeoutMs : 0;
    const timer = window.setTimeout(() => {
      cancel();
      setAction(undefined);
      setSnapshot(undefined);
      if (isWrite(action)) send('read');
      else setNotice('timeout');
    }, confirmMs + downloadMs + 15_000);
    pending.current = { action, timer, requestId, version };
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
      if (data.status !== 'success' || !valid(data, job)) {
        setNotice(typeof data.status === 'string' && data.status !== 'success' ? data.status : 'failed');
        setSnapshot(undefined);
        return;
      }
      setSnapshot(data);
      if (job.action === 'read' && !data.offline) {
        send('versions', data.revision);
        return;
      }
      setNotice(isWrite(job.action) ? 'success' : data.offline ? 'offline' : data.busy ? 'busy' : '');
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
  function install(selected: string) {
    if (!disabled && selected !== snapshot.version && snapshot.versions.includes(selected)) send('install', snapshot.revision, selected);
  }
  function remove() {
    if (!disabled && snapshot.version) send('remove', snapshot.revision);
  }
  function cancelInstall() {
    if (pending.current?.action !== 'install') return;
    cancel();
    send('read');
  }
  return { snapshot, notice, disabled, action, install, remove, cancelInstall, refresh: () => send('read') };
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
      case 'tool': return label(reason, '未找到可信的 Node.js 和配套 npm。下载未开始，原 SDK 未改动。请在 VS Code 用户设置中指定 ccGui.nodePath 后刷新。', 'Could not find a trusted Node.js installation with npm. Download did not start. The SDK is unchanged. Set ccGui.nodePath in VS Code user settings and refresh.');
      case 'toolChanged': return label(reason, '确认期间 Node.js 或 npm 已变化，原 SDK 未改动。请检查当前 Node.js 版本后刷新。', 'Node.js or npm changed during confirmation. The SDK is unchanged. Check the active Node.js version and refresh.');
      case 'npmStart': return label(reason, '无法启动 npm，原 SDK 未改动。请检查 Node.js 的执行权限后刷新重试。', 'Could not start npm. The SDK is unchanged. Check Node.js permissions, then refresh and retry.');
      case 'npmTimeout': return label(reason, 'npm 下载超时，原 SDK 未改动。请检查网络和代理设置后刷新重试。', 'npm download timed out. The SDK is unchanged. Check network and proxy settings, then refresh and retry.');
      case 'npm': return label(reason, 'npm 下载或安装失败，原 SDK 未改动。请检查 npm、网络和代理设置后刷新重试。', 'npm download or installation failed. The SDK is unchanged. Check npm, network and proxy settings, then refresh and retry.');
      case 'package': return label(reason, '下载的 SDK 未通过包完整性或版本校验，原 SDK 未改动。请刷新后重新选择版本。', 'SDK package verification failed. The SDK is unchanged. Refresh and choose a release again.');
      case 'replace': return label(reason, '备份或替换失败，原 SDK 未改动。请检查目录权限和文件占用后刷新。', 'Backup or replacement failed. The SDK is unchanged. Check directory permissions and open files, then refresh.');
      case 'runtime': return label(reason, 'npm 未完整安装适用于本机的 Claude 程序。原 SDK 未改动，请检查网络或代理后刷新重试。', 'npm did not install the Claude executable for this platform. The SDK is unchanged. Check your connection or proxy, refresh and retry.');
      case 'retained': return label(reason, '目录存在冲突。请检查 dependencies 下的 claude-sdk.backup-* 备份。', 'Directory conflict. Check claude-sdk.backup-* under dependencies.');
      case 'disconnected': return label(reason, '无法连接到 VS Code，请重新打开设置后刷新。', 'Cannot reach VS Code. Reopen settings and refresh.');
      case 'timeout': return label(reason, '等待超时，请刷新查看当前状态。', 'Timed out. Refresh to check the current state.');
      default: return label('failed', '操作失败，请检查网络、npm 和目录权限后刷新。', 'Check the network, npm and directory permissions, then refresh.');
    }
  }
  return { t, message };
}

// Keep manual checks reachable even when the provider catalog is unavailable.
function CliSettings() {
  const { t } = useTranslation();
  const settings = useContext(SearchContext);
  const tool = useUpdateController()?.tool;
  return <>
    <section className="ccgui-sdk-tool">
      <header>
        <h3><img src={codex} alt="" />{t('settings.cli.tools.codex.name')}</h3>
        {tool?.id === 'codex' && <CliUpdateControl tool={tool} />}
      </header>
      <button type="button" className="ccgui-sdk-manage" onClick={() => settings?.navigate('providers', 'cli')}>
        {t('settings.dependency.codexMigratedTitle')}
        <span aria-hidden="true" className="codicon codicon-chevron-right" />
      </button>
    </section>
    {tool && tool.id !== 'codex' && <section className="ccgui-sdk-tool">
      <header>
        <h3>
          <span aria-hidden="true"><ProviderModelIcon providerId={tool.id} size={22} /></span>
          {t(tool.nameKey)}
        </h3>
        <CliUpdateControl tool={tool} />
      </header>
    </section>}
    {tool && <><AutoCheckChoice /><CliUpdateNotice /></>}
  </>;
}

export default function ManagedSdk() {
  const { t } = useTranslation();
  return <div className="ccgui-sdk">
    <SdkPanel />
    <CliSettings />
    <details className="ccgui-sdk-help">
      <summary>
        <span aria-hidden="true" className="codicon codicon-question" />
        {t('settings.dependency.installHelp')}
        <span aria-hidden="true" className="codicon codicon-chevron-down" />
      </summary>
      <p>{t('settings.dependency.description')}</p>
      <p>{t('settings.dependency.installPolicyTip')}</p>
      <p>{t('settings.dependency.codexMigratedDesc')}</p>
    </details>
  </div>;
}

function SdkPanel() {
  const { t, message } = useSdkLabels();
  const { snapshot, notice, disabled, action, install, remove, cancelInstall, refresh } = useManagedSdk();
  const installedVersion = snapshot?.version ?? undefined;
  const installed = !!installedVersion;
  const latestVersion = snapshot?.latestVersion;
  const sdk = SDK_DEFINITIONS[0];
  return <section className={styles.dependencySection} aria-busy={!!action}>
    <div className={styles.heading}>
      <h3>{t('settings.dependency.title')}</h3>
      {action === 'install'
        ? <button type="button" className={styles.quiet} onClick={cancelInstall}>{t('common.cancel')}</button>
        : <button type="button" className={styles.quiet} onClick={refresh} disabled={!!action}
          aria-label={t('chat.refresh')} title={t('chat.refresh')}>
          <i aria-hidden="true" className="codicon codicon-refresh" />
        </button>}
    </div>
    <div>
      {snapshot ? <SdkRow name={t(sdk.nameKey)} key={snapshot.revision}
        info={{
          id: sdk.id, name: t(sdk.nameKey), status: installed ? 'installed' : 'not_installed',
          installedVersion, latestVersion, hasUpdate: compareVersions(installedVersion, latestVersion) < 0,
        }}
        versionInfo={{
          sdkId: sdk.id, versions: snapshot.versions, source: snapshot.source === 'builtin' ? 'fallback' : snapshot.source, latestVersion, error: snapshot.error,
        }}
        loading={action === 'versions'} busy={disabled} failed={false} progress="" nodeAvailable={null}
        onApply={install} onUninstall={remove} onRetry={refresh} />
        : <div className={styles.sdk}>
          <div className={styles.row}>
            <span aria-hidden="true" className="codicon codicon-package" />
            <span>{t(sdk.nameKey)}</span>
          </div>
          {action === 'read' && <p className={styles.hint} role="status">{t('settings.dependency.loading')}</p>}
        </div>}
      {notice && <div className={styles.hint} role={snapshot ? 'status' : 'alert'}>
        {message(notice)} {snapshot?.backup}
      </div>}
    </div>
  </section>;
}
