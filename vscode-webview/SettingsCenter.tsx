import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import type { AppSettingsOverlayProps } from '../webview/src/components/AppSettingsOverlay';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import SettingsHeader from '../webview/src/components/settings/SettingsHeader';
import SettingsSidebar, { type SettingsTab } from '../webview/src/components/settings/SettingsSidebar';
import { useSettingsPageState } from '../webview/src/components/settings/hooks/useSettingsPageState';
import styles from '../webview/src/components/settings/style.module.less';
import { NotificationChoices, UpdateChoices } from './NotificationChoices';

const Usage = lazy(() => import('../webview/src/components/UsageStatistics/UsageStatistics'));
const Hooks = lazy(() => import('../webview/src/components/settings/HooksSection'));
const Backup = lazy(() => import('../webview/src/components/settings/BackupSection'));
const tabs: SettingsTab[] = ['basic', 'providers', 'dependencies', 'usage', 'hooks'];

export default function SettingsCenter(props: AppSettingsOverlayProps) {
  const { setCurrentView, settingsInitialTab } = useUIState();
  const page = useSettingsPageState({
    initialTab: settingsInitialTab && tabs.includes(settingsInitialTab) ? settingsInitialTab : 'basic',
    isCodexMode: props.currentProvider === 'codex', disabledTabs: [],
  });
  const { currentTab, isCollapsed, handleTabChange, usageReturnTab } = page;
  const main = useRef<HTMLElement>(null);
  const usage = currentTab === 'usage';
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [currentTab]);

  return <div className={styles.settingsPage + ' ccgui-center'}>
    <SettingsHeader usage={usage} onClose={() => usage ? handleTabChange(usageReturnTab) : setCurrentView('chat')} />
    <div className={styles.settingsMain}>
      <SettingsSidebar currentTab={currentTab} onTabChange={handleTabChange} availableTabs={tabs}
        isCollapsed={isCollapsed} onToggleCollapse={page.toggleManualCollapse} />
      <main ref={main} className={styles.settingsContent + (usage ? ' ' + styles.usageContent : '')}>
        <Suspense fallback={null}>
          {currentTab === 'basic' && <NotificationChoices />}
          {currentTab === 'providers' && <Backup />}
          {currentTab === 'dependencies' && <UpdateChoices />}
          {currentTab === 'usage' && <Usage />}
          {currentTab === 'hooks' && <Hooks />}
        </Suspense>
      </main>
    </div>
  </div>;
}
