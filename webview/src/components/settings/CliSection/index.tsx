import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRecord } from '../../../../../vscode-webview/pageState';
import { copyToClipboard } from '../../../utils/copyUtils';
import { openBrowserExternal } from '../../../utils/bridge';
import { AutoCheckChoice, CliUpdateNotice } from '../../CliUpdate';
import { useUpdateController } from '../../CliUpdate/CliUpdateProvider';
import CliToolList from './CliToolList';
import InstallDialog from './InstallDialog';
import { useHiddenCliProviders } from '../../../hooks/useCliProviderVisibility';
import { setCliProviderHidden } from '../../../utils/cliProviderVisibility';
import {
  CLI_TOOL_DEFINITIONS,
  type CliStatusMap,
  type CliToolDefinition,
  type CliToolId,
} from '../../../types/cliTool';
import styles from './style.module.less';

interface CliSectionProps {
  activeProvider?: string;
  addToast?: (message: string, type: 'info' | 'success' | 'warning' | 'error') => void;
}

/** Java may not answer get_cli_status (handler absent) — show an error instead of spinning forever. */
const CLI_STATUS_TIMEOUT_MS = 15_000;

const sendToJava = (message: string) => {
  if (window.sendToJava) {
    window.sendToJava(message);
  }
};

const parseCliStatusPayload = (json: string): CliStatusMap | null => {
  try {
    const parsed: unknown = JSON.parse(json);
    if (!isRecord(parsed) || typeof parsed.error === 'string') return null;
    const map: CliStatusMap = {};
    for (const def of CLI_TOOL_DEFINITIONS) {
      const entry = parsed[def.id];
      if (entry === undefined) continue;
      if (!isRecord(entry) || entry.id !== def.id || typeof entry.installed !== 'boolean') return null;
      const { name, installed, version, minimumVersion, path, error } = entry;
      if ((version !== undefined && typeof version !== 'string') || (path !== undefined && typeof path !== 'string')
        || (error !== undefined && typeof error !== 'string')
        || (minimumVersion !== undefined && typeof minimumVersion !== 'string')) return null;
      if (def.id === 'codex' && error !== undefined) {
        if (error === 'old') {
          if (!installed || !version || !minimumVersion || !/^\d+\.\d+\.\d+$/.test(minimumVersion)) return null;
        } else if (installed || (error !== 'failed' && error !== 'missing')) return null;
      }
      map[def.id] = { id: def.id, binaryName: def.binaryName, name: typeof name === 'string' ? name : def.binaryName,
        installed, version, minimumVersion, path, error };
    }
    return map;
  } catch {
    return null;
  }
};

const CliSection = ({ addToast, activeProvider }: CliSectionProps) => {
  const { t } = useTranslation();
  const [statusMap, setStatusMap] = useState<CliStatusMap>({});
  const [loading, setLoading] = useState(true);
  const [statusError, setStatusError] = useState(false);
  const [installTool, setInstallTool] = useState<CliToolDefinition | null>(null);
  const addToastRef = useRef(addToast);
  const statusTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hiddenProviders = useHiddenCliProviders();
  const controller = useUpdateController();
  const updatedVersion = controller?.job?.version;
  const refreshAfterUpdate = useRef(false);

  useEffect(() => {
    addToastRef.current = addToast;
  }, [addToast]);

  const clearStatusTimeout = useCallback(() => {
    if (statusTimeoutRef.current !== null) {
      clearTimeout(statusTimeoutRef.current);
      statusTimeoutRef.current = null;
    }
  }, []);

  const failStatus = useCallback(() => {
    statusTimeoutRef.current = null;
    setStatusMap({});
    setStatusError(true);
    setLoading(false);
  }, []);

  const requestStatus = useCallback(() => {
    clearStatusTimeout();
    setLoading(true);
    setStatusError(false);
    statusTimeoutRef.current = setTimeout(failStatus, CLI_STATUS_TIMEOUT_MS);
    sendToJava(activeProvider ? 'get_cli_status:catalog' : 'get_cli_status:');
  }, [activeProvider, clearStatusTimeout, failStatus]);

  useEffect(() => {
    const previous = window.updateCliStatus;
    const receive = (json: string) => {
      if (window.updateCliStatus !== receive || statusTimeoutRef.current === null) return;
      clearStatusTimeout();
      const parsed = parseCliStatusPayload(json);
      // A payload that parses but matches no known tool means the shape is
      // unknown — treat it as an error, not "everything not installed".
      if (!parsed || Object.keys(parsed).length === 0) return failStatus();
      setStatusMap(parsed);
      setStatusError(false);
      setLoading(false);
    };

    window.updateCliStatus = receive;
    requestStatus();

    return () => {
      if (window.updateCliStatus === receive) window.updateCliStatus = previous;
      clearStatusTimeout();
    };
  }, [requestStatus, clearStatusTimeout, failStatus]);

  // An upgrade can change the selected launcher as well as its version. Wait for
  // any pre-upgrade read to settle before asking the host for a new catalog.
  useEffect(() => {
    if (updatedVersion) refreshAfterUpdate.current = true;
  }, [updatedVersion]);

  useEffect(() => {
    if (loading || !refreshAfterUpdate.current) return;
    refreshAfterUpdate.current = false;
    requestStatus();
  }, [loading, requestStatus, updatedVersion]);

  const handleCopy = useCallback(async (text: string) => {
    const ok = await copyToClipboard(text);
    addToastRef.current?.(
      ok ? t('settings.cli.copied') : t('settings.cli.copyFailed'),
      ok ? 'success' : 'error',
    );
  }, [t]);

  const openInstallGuide = useCallback((id: CliToolId) => {
    const def = CLI_TOOL_DEFINITIONS.find((item) => item.id === id) ?? null;
    setInstallTool(def);
  }, []);

  const openDocs = useCallback((url: string) => {
    // CLI docs pages are SPAs that often render blank in the embedded JCEF
    // preview — open them in the system default browser instead.
    openBrowserExternal(url);
  }, []);
  const toggleSwitcherVisibility = useCallback((id: CliToolId, hidden: boolean) => {
    setCliProviderHidden(id, hidden);
  }, []);

  const { installedCount, totalCount, hasStatus } = useMemo(() => {
    const total = CLI_TOOL_DEFINITIONS.length;
    const known = CLI_TOOL_DEFINITIONS.filter((tool) => statusMap[tool.id] !== undefined);
    const installed = known.filter((tool) => statusMap[tool.id]?.installed).length;
    return {
      installedCount: installed,
      totalCount: total,
      hasStatus: known.length > 0,
    };
  }, [statusMap]);

  const summaryClass =
    hasStatus && installedCount === totalCount
      ? styles.ready
      : hasStatus && installedCount > 0
        ? styles.partial
        : undefined;

  return (
    <div className={styles.cliSection}>
      <div className={styles.header}>
        <div className={styles.headerTitleRow}>
          <div className={styles.headerTitleGroup}>
            <h4 className={styles.headerTitle}>{t('settings.cli.listTitle')}</h4>
            {hasStatus && !loading && (
              <span className={`${styles.summaryBadge} ${summaryClass ?? ''}`}>
                {t('settings.cli.summary', {
                  installed: installedCount,
                  total: totalCount,
                })}
              </span>
            )}
          </div>
          <button
            type="button"
            className={styles.refreshBtn}
            onClick={() => {
              requestStatus();
              if (!controller?.job && controller?.current.result) controller.current.check(true);
            }}
            disabled={loading}
            title={t('settings.cli.refresh')}
            aria-label={t('settings.cli.refresh')}
          >
            <span className={`codicon codicon-refresh ${loading ? 'codicon-modifier-spin' : ''}`} />
            <span className={styles.refreshLabel}>{t('settings.cli.refresh')}</span>
          </button>
        </div>
        <p className={styles.headerHint}>{t('settings.cli.hint')}</p>
        <AutoCheckChoice className={styles.autoChecks} />
      </div>

      <CliUpdateNotice />
      <CliToolList
        activeProvider={activeProvider}
        loading={loading}
        statusError={statusError}
        statusMap={statusMap}
        onRefresh={requestStatus}
        onOpenInstall={openInstallGuide}
        onOpenDocs={openDocs}
        hiddenProviders={hiddenProviders}
        onToggleSwitcherVisibility={toggleSwitcherVisibility}
      />

      {!loading && !statusError && Object.keys(statusMap).length > 0 && (
        <p className={styles.moreComing}>{t('settings.cli.moreComingSoon')}</p>
      )}

      <InstallDialog
        tool={installTool}
        onClose={() => setInstallTool(null)}
        onCopy={handleCopy}
        onOpenDocs={openDocs}
      />
    </div>
  );
};

export default CliSection;
