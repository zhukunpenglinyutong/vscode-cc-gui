import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import type { AppSettingsOverlayProps } from '../webview/src/components/AppSettingsOverlay';
import { useUIState } from '../webview/src/contexts/UIStateContext';
import SettingsHeader from '../webview/src/components/settings/SettingsHeader';
import SettingsSidebar, { type SettingsTab } from '../webview/src/components/settings/SettingsSidebar';
import { useSettingsPageState } from '../webview/src/components/settings/hooks/useSettingsPageState';
import styles from '../webview/src/components/settings/style.module.less';
import { SearchContext, type SearchDestination } from '../webview/src/components/settings/preview/SearchResults';
import './chatPreferences.css';

const Usage = lazy(() => import('../webview/src/components/UsageStatistics/UsageStatistics'));
const Hooks = lazy(() => import('../webview/src/components/settings/HooksSection'));
const Basic = lazy(() => import('./BasicSettings'));
const Providers = lazy(() => import('./ProviderSettings'));
const ManagedSdk = lazy(() => import('./ManagedSdk'));
const Ecosystem = lazy(() => import('./EcosystemSettings'));
const Advanced = lazy(() => import('./AdvancedSettings'));

// Keep the editors and their saved settings available for a later rollout.
const hiddenTabs: readonly SettingsTab[] = ['prompts', 'promptEnhancer', 'commit', 'pets'];

export default function SettingsCenter(props: AppSettingsOverlayProps) {
  const { setCurrentView, settingsInitialTab, settingsProviderSubTab } = useUIState();
  const page = useSettingsPageState({
    initialTab: settingsInitialTab && hiddenTabs.includes(settingsInitialTab) ? 'basic' : settingsInitialTab,
    isCodexMode: props.currentProvider === 'codex', disabledTabs: [],
  });
  const { isCollapsed, handleTabChange, usageReturnTab } = page;
  const [query, setQuery] = useState<string | null>(null);
  const [destination, setDestination] = useState<SearchDestination>();
  const currentTab = page.currentTab;
  const showSearch = currentTab !== 'basic' && !!query?.trim();
  const visibleTab = showSearch ? 'basic' : currentTab;
  function navigate(tab: SettingsTab, target?: SearchDestination) {
    if (hiddenTabs.includes(tab)) return;
    setQuery(null);
    setDestination(target);
    handleTabChange(tab);
  }
  const main = useRef<HTMLElement>(null);
  const usage = currentTab === 'usage';
  useLayoutEffect(() => {
    if (main.current) main.current.scrollTop = 0;
  }, [currentTab]);

  return <div className={styles.settingsPage + ' ccgui-center'}>
    <SettingsHeader usage={usage} query={query} onQuery={setQuery}
      groupedList={['mcp', 'skills', 'hooks'].includes(visibleTab)} onClose={() => usage ? handleTabChange(usageReturnTab) : setCurrentView('chat')} />
    <div className={styles.settingsMain}>
      <SettingsSidebar hiddenTabs={hiddenTabs} currentTab={visibleTab} onTabChange={navigate}
        isCollapsed={isCollapsed} onToggleCollapse={page.toggleManualCollapse} />
      <SearchContext.Provider value={{ query: query?.trim() ?? '', navigate, destination, hiddenTabs, isCodex: props.currentProvider === 'codex' }}>
        {/* Search is temporary. Keep the editor, its original revision and pending replies together. */}
        <main hidden={showSearch} ref={main} data-panel={currentTab}
          className={styles.settingsContent + (usage ? ' ' + styles.usageContent : '')}>
          <Suspense key={currentTab} fallback={null}>
            {currentTab === 'basic' && <Basic {...props} />}
            {currentTab === 'providers' && <Providers currentProvider={props.currentProvider} initialSubTab={destination === 'cli' ? 'cli' : settingsProviderSubTab} />}
            {currentTab === 'dependencies' && <ManagedSdk />}
            {(currentTab === 'agents' || currentTab === 'prompts' || currentTab === 'mcp' || currentTab === 'skills') &&
              <Ecosystem currentProvider={props.currentProvider} tab={currentTab} />}
            {(currentTab === 'commit' || currentTab === 'promptEnhancer' || currentTab === 'permissions'
              || currentTab === 'other' || currentTab === 'community') && <Advanced {...props} tab={currentTab} />}
            {currentTab === 'usage' && <Usage />}
            {currentTab === 'hooks' && <Hooks />}
          </Suspense>
        </main>
        {showSearch && <main data-panel="basic" className={styles.settingsContent}>
          <Suspense fallback={null}><Basic {...props} /></Suspense>
        </main>}
      </SearchContext.Provider>
    </div>
  </div>;
}
