import { LocalSettings, SettingsLinks, type Section } from './LocalSettings';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  keys, labels, readNotifications, saveNotification, type Choices,
} from '../../../../vscode-webview/chatPreferences';
import { CliUpdateControl, CliUpdateNotice } from '../CliUpdate';
import { useUpdateController } from '../CliUpdate/CliUpdateProvider';
import { setAutoChecks, useAutoChecks } from '../CliUpdate/useCliUpdate';
import { getChatZoom, saveChatZoom, subscribeChatZoom } from '../../utils/chatZoomPreference';
import { getFontSizeLevel, saveFontSizeLevel, subscribeFontSizeLevel } from '../../utils/fontSizePreference';
import { FONT_SIZE_LEVEL_MAP } from '../../utils/fontScale';
import '../../../../vscode-webview/chatPreferences.css';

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

function UpdateChoices() {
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

function ChatPreferencesDialog({ close, select }: { close: () => void; select: (name: Section) => void }) {
  const { t } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [choices, setChoices] = useState<Choices>({});
  const [loadingFailed, setLoadingFailed] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    dialog.current?.showModal();
    window.addEventListener('ccgui-binding', close);
    const stop = readNotifications(setChoices, () => setLoadingFailed(true));
    return () => {
      window.removeEventListener('ccgui-binding', close);
      stop();
    };
  }, [close]);

  async function change(key: keyof Choices, enabled: boolean) {
    if (pending) return;
    setPending(true);
    if (await saveNotification(key, enabled)) setChoices(old => ({ ...old, [key]: enabled }));
    setPending(false);
  }

  return <dialog ref={dialog} className="chat-preferences" aria-label={t('chatPreferences.title')} onClose={close}>
    <header>
      <strong>{t('chatPreferences.title')}</strong>
      <button className="icon-button" aria-label={t('common.close')} onClick={close}>
        <span className="codicon codicon-close" />
      </button>
    </header>
    <SettingsLinks select={select} />
    <DisplayChoices />
    <UpdateChoices />
    {loadingFailed ? <p role="alert">{t('chatPreferences.read')}</p> : keys.map(key =>
      <label key={key}>
        {t('settings.basic.' + labels[key])}
        <input type="checkbox" name={key} checked={choices[key] ?? false}
          disabled={pending || choices[key] === undefined} onChange={e => change(key, e.target.checked)} />
      </label>)}
  </dialog>;
}

export function ChatPreferences() {
  const { t } = useTranslation();
  const [open, setOpen] = useState<boolean | Section>(false);
  const close = useCallback(() => setOpen(false), []);
  return <>
    <button className="icon-button chat-preferences-button" onClick={() => setOpen(true)}
      data-tooltip={t('chatPreferences.title')} aria-label={t('chatPreferences.title')} aria-haspopup="dialog">
      <span className="codicon codicon-bell" />
    </button>
    {open === true && <ChatPreferencesDialog close={close} select={setOpen} />}
    {typeof open === 'string' && <LocalSettings section={open} close={close} back={() => setOpen(true)} />}
  </>;
}
