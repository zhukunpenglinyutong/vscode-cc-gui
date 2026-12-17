import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  keys, labels, readNotifications, saveNotification, type Choices,
} from './chatPreferences';
import { CliUpdateControl, CliUpdateNotice } from '../webview/src/components/CliUpdate';
import { useUpdateController } from '../webview/src/components/CliUpdate/CliUpdateProvider';
import { setAutoChecks, useAutoChecks } from '../webview/src/components/CliUpdate/useCliUpdate';
import { getChatZoom, saveChatZoom, subscribeChatZoom } from '../webview/src/utils/chatZoomPreference';
import { getFontSizeLevel, saveFontSizeLevel, subscribeFontSizeLevel } from '../webview/src/utils/fontSizePreference';
import { FONT_SIZE_LEVEL_MAP } from '../webview/src/utils/fontScale';
import './chatPreferences.css';

function DisplayChoices() {
  const { t } = useTranslation();
  const [level, setLevel] = useState(getFontSizeLevel);
  const [zoom, setZoom] = useState(getChatZoom);
  useEffect(() => subscribeFontSizeLevel(() => setLevel(getFontSizeLevel())), []);
  useEffect(() => subscribeChatZoom(setZoom), []);
  const percentages = new Set([50, 75, 90, 100, 110, 125, 150, 175, 200, Math.round(zoom * 100)]);
  return <>
    <label>
      {t('settings.basic.fontSize.label')}
      <select value={level} onChange={e => saveFontSizeLevel(Number(e.target.value))}>
        {Object.keys(FONT_SIZE_LEVEL_MAP).map(value =>
          <option key={value} value={value}>{t('settings.basic.fontSize.level' + value)}</option>)}
      </select>
    </label>
    <label>
      {t('chatPreferences.zoom')}
      <select value={Math.round(zoom * 100)} onChange={e => saveChatZoom(Number(e.target.value) / 100)}>
        {[...percentages].sort((a,b) => a-b).map(value =>
          <option key={value} value={value}>{value}%</option>)}
      </select>
    </label>
  </>;
}

export function UpdateChoices() {
  const { t } = useTranslation();
  const controller = useUpdateController();
  const enabled = useAutoChecks();
  if (!controller?.tool) return null;
  return <>
    <label>
      {t('settings.cli.update.auto')}
      <input type="checkbox" checked={enabled} onChange={event => {
        if (!event.target.checked && controller.job?.status === 'queued') controller.clearJob();
        setAutoChecks(event.target.checked);
      }} />
    </label>
    <CliUpdateControl tool={controller.tool} />
    <CliUpdateNotice />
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
