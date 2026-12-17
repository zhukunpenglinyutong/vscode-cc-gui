import { lazy, Suspense, useLayoutEffect, useRef } from 'react';
import type { AppSettingsOverlayProps } from '../webview/src/components/AppSettingsOverlay';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import SettingsHeader from '../webview/src/components/settings/SettingsHeader';
import SettingsSidebar from '../webview/src/components/settings/SettingsSidebar';
import { useSettingsPageState } from '../webview/src/components/settings/hooks/useSettingsPageState';
import styles from '../webview/src/components/settings/style.module.less';
import './chatPreferences.css';

const Usage = lazy(() => import('../webview/src/components/UsageStatistics/UsageStatistics'));
const Hooks = lazy(() => import('../webview/src/components/settings/HooksSection'));
const Basic = lazy(() => import('./BasicSettings'));
const Providers = lazy(() => import('./ProviderSettings'));
const Dependencies = lazy(() => import('./DependenciesSettings'));
const Ecosystem = lazy(() => import('./EcosystemSettings'));
const Advanced = lazy(() => import('./AdvancedSettings'));

export default function SettingsCenter(props: AppSettingsOverlayProps) {
  const { setCurrentView, settingsInitialTab, settingsProviderSubTab } = useUIState();
  const page = useSettingsPageState({
    initialTab: settingsInitialTab,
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
      <SettingsSidebar currentTab={currentTab} onTabChange={handleTabChange}
        isCollapsed={isCollapsed} onToggleCollapse={page.toggleManualCollapse} />
      <main ref={main} className={styles.settingsContent + (usage ? ' ' + styles.usageContent : '')}>
        <Suspense fallback={null}>
          {currentTab === 'basic' && <Basic {...props} />}
          {currentTab === 'providers' && <Providers currentProvider={props.currentProvider} initialSubTab={settingsProviderSubTab} />}
          {currentTab === 'dependencies' && <Dependencies currentProvider={props.currentProvider} />}
          {(currentTab === 'agents' || currentTab === 'prompts' || currentTab === 'mcp' || currentTab === 'skills') &&
            <Ecosystem currentProvider={props.currentProvider} tab={currentTab} />}
          {(currentTab === 'commit' || currentTab === 'promptEnhancer' || currentTab === 'permissions'
            || currentTab === 'other' || currentTab === 'community') && <Advanced {...props} tab={currentTab} />}
          {currentTab === 'usage' && <Usage />}
          {currentTab === 'hooks' && <Hooks />}
        </Suspense>
      </main>
    </div>
  </div>;
}
