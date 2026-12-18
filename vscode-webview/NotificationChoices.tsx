import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { confirmChange, readNotifications, saveNotification, type Choices } from './chatPreferences';
import { getChatZoom, saveChatZoom, subscribeChatZoom } from '../webview/src/utils/chatZoomPreference';
import { NotificationSettingsGroup } from '../webview/src/components/settings/BasicConfigSection/NotificationSettingsGroup';
import ListboxSelect from '../webview/src/components/settings/shared/ListboxSelect';
import styles from '../webview/src/components/settings/BasicConfigSection/style.module.less';

function MessageZoom() {
  const { t } = useTranslation();
  const [zoom, setZoom] = useState(getChatZoom);
  useEffect(() => subscribeChatZoom(setZoom), []);
  const current = Math.round(zoom * 100);
  const percentages = new Set([50, 75, 90, 100, 110, 125, 150, 175, 200, current]);
  const label = t('chatPreferences.zoom');
  return <div className={styles.fontSizeSection}>
    <div className={styles.fieldHeader}>
      <span className="codicon codicon-zoom-in" />
      <span className={styles.fieldLabel}>{label}</span>
    </div>
    <ListboxSelect ariaLabel={label} value={String(current)}
      options={[...percentages].sort((a, b) => a - b).map(value => ({ value: String(value), label: value + '%' }))}
      onChange={value => saveChatZoom(Number(value) / 100)} />
  </div>;
}

export function NotificationChoices() {
  const { t } = useTranslation();
  const [choices, setChoices] = useState<Choices>();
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

  return <>
    <MessageZoom />
    {loadingFailed ? <p role="alert">{t('chatPreferences.read')}</p> : <NotificationSettingsGroup
      disabled={!choices || pending}
      askUserQuestionNotificationEnabled={!!choices?.ask_user_question_notification_enabled}
      onAskUserQuestionNotificationEnabledChange={value => change('ask_user_question_notification_enabled', value)}
      askUserQuestionSoundNotificationEnabled={!!choices?.ask_user_question_sound_notification_enabled}
      onAskUserQuestionSoundNotificationEnabledChange={value => change('ask_user_question_sound_notification_enabled', value)}
      taskCompletionNotificationEnabled={!!choices?.task_completion_notification_enabled}
      onTaskCompletionNotificationEnabledChange={value => change('task_completion_notification_enabled', value)}
      soundNotificationEnabled={!!choices?.sound_notification_enabled}
      onSoundNotificationEnabledChange={value => change('sound_notification_enabled', value)}
      systemNotificationOnlyWhenUnfocused={!!choices?.system_notification_only_when_unfocused}
      onSystemNotificationOnlyWhenUnfocusedChange={value => change('system_notification_only_when_unfocused', value)}
      soundOnlyWhenUnfocused={!!choices?.sound_only_when_unfocused}
      onSoundOnlyWhenUnfocusedChange={value => change('sound_only_when_unfocused', value)}
    />}
    {(choices?.sound_notification_enabled || choices?.ask_user_question_sound_notification_enabled) &&
      <button type="button" className={styles.soundTestBtn} disabled={pending}
        title={t('settings.basic.soundNotification.testSound')}
        aria-label={t('settings.basic.soundNotification.testSound')}
        onClick={() => void confirmChange('test_sound:')}>
        <span className="codicon codicon-play" aria-hidden="true" />
      </button>}
  </>;
}
