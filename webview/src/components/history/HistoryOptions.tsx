import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isRecord } from '../../../../vscode-webview/pageState';

export function HistoryOptions() {
  const { t } = useTranslation();
  const [settings,set] = useState<{ auto:boolean; seconds:number; remote:boolean }>();
  const [busy,setBusy] = useState(false);
  const [failed,setFailed] = useState(false);
  useEffect(()=>{
    const requestId = crypto.randomUUID();
    const receive = (event: Event) => {
      const data:unknown = event instanceof CustomEvent ? event.detail : null;
      if (!isRecord(data) || data.requestId !== requestId || typeof data.loadHistoryOnStartup !== 'boolean'
        || typeof data.historyLoadTimeoutSeconds !== 'number' || typeof data.sessionGitRepositoryMatchingEnabled !== 'boolean') return;
      set({auto:data.loadHistoryOnStartup, seconds:data.historyLoadTimeoutSeconds, remote:data.sessionGitRepositoryMatchingEnabled});
      clearTimeout(timer);
    };
    const timer = window.setTimeout(()=>setFailed(true),5000);
    window.addEventListener('ccgui-history-options',receive);
    window.sendToJava?.('get_load_history_on_startup:'+JSON.stringify({requestId}));
    return ()=>{
      clearTimeout(timer);
      window.removeEventListener('ccgui-history-options',receive);
    };
  },[]);
  async function save(key:string, payload:object, next:typeof settings) {
    if (busy) return;
    const generation = window.__ccguiBinding;
    setBusy(true);
    const accepted = await window.__ccguiRequest?.('set_'+key+':'+JSON.stringify(payload)).catch(()=>false);
    if (generation !== window.__ccguiBinding) return;
    setBusy(false);
    setFailed(!accepted);
    if (accepted) {
      set(next);
      if (settings?.remote !== next?.remote) window.dispatchEvent(new Event('ccgui-refresh-history'));
    }
  }
  if (!settings) return failed ? <span role="alert">{t('chatPreferences.read')}</span> : null;
  const {auto,seconds} = settings;
  return <details style={{padding:'4px 12px'}}>
    <summary style={{cursor:'pointer'}}>{t('settings.basic.loadHistoryOnStartup.label')}</summary>
    <label style={{display:'block'}}><input type="checkbox" disabled={busy} checked={auto}
      onChange={()=>void save('load_history_on_startup',{loadHistoryOnStartup:!auto},{...settings,auto:!auto})} />
      {t('settings.basic.loadHistoryOnStartup.label')}</label>
    <label>{t('settings.basic.historyLoadTimeout.label')} <input type="number" min={5} max={120} disabled={busy}
      key={seconds} defaultValue={seconds} style={{width:56}} onBlur={event=>{
        const value = event.currentTarget.valueAsNumber;
        event.currentTarget.value = String(seconds);
        if (!Number.isInteger(value) || value<5 || value>120) return setFailed(true);
        if (value!==seconds) void save('history_load_timeout',{historyLoadTimeoutSeconds:value},{...settings,seconds:value});
      }}/> {t('settings.basic.historyLoadTimeout.unit')}</label>
    <label style={{display:'block'}} title={t('settings.basic.sessionGitRepositoryMatching.hint')}>
      <input type="checkbox" disabled={busy} checked={settings.remote}
        onChange={()=>void save('session_git_repository_matching_enabled',
          {sessionGitRepositoryMatchingEnabled:!settings.remote},{...settings,remote:!settings.remote})} />
      {t('settings.basic.sessionGitRepositoryMatching.label')}</label>
    {failed && <div role="alert">{t('chatPreferences.retry')}</div>}
  </details>;
}
