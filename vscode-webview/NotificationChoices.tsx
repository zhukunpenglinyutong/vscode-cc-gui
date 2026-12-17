import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  keys, labels, readNotifications, saveNotification, type Choices,
} from './chatPreferences';
import { getChatZoom, saveChatZoom, subscribeChatZoom } from '../webview/src/utils/chatZoomPreference';
import './chatPreferences.css';

function DisplayChoices() {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(getChatZoom);
  useEffect(() => subscribeChatZoom(setZoom), []);
  const percentages = new Set([50, 75, 90, 100, 110, 125, 150, 175, 200, Math.round(zoom * 100)]);
  return <>
    <label>
      {t('chatPreferences.zoom')}
      <select value={Math.round(zoom * 100)} onChange={e => saveChatZoom(Number(e.target.value) / 100)}>
        {[...percentages].sort((a,b) => a-b).map(value =>
          <option key={value} value={value}>{value}%</option>)}
      </select>
    </label>
  </>;
}

export function NotificationChoices() {
  const { t } = useTranslation();
  const [choices, setChoices] = useState<Choices>({});
  const [loadingFailed, setLoadingFailed] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    return readNotifications(setChoices, () => setLoadingFailed(true));
  }, []);

  async function change(key: keyof Choices, enabled: boolean) {
    if (pending) return;
    setPending(true);
    if (await saveNotification(key, enabled)) setChoices(old => ({ ...old, [key]: enabled }));
    setPending(false);
  }

  return <section className="chat-preferences">
    <DisplayChoices />
    {loadingFailed ? <p role="alert">{t('chatPreferences.read')}</p> : keys.map(key =>
      <label key={key}>
        {t('settings.basic.' + labels[key])}
        <input type="checkbox" name={key} checked={choices[key] ?? false}
          disabled={pending || choices[key] === undefined} onChange={e => change(key, e.target.checked)} />
      </label>)}
  </section>;
}
