import { notificationFields, notificationKey, type NotificationKey } from '../src/bridge/chatPreferences';
import i18n from '../webview/src/i18n/config';
import { isRecord } from './pageState';

export type Choices = Partial<Record<NotificationKey, boolean>>;
export const labels: Record<NotificationKey,string> = {
  ask_user_question_notification_enabled:'askUserQuestionNotification.label',
  ask_user_question_sound_notification_enabled:'askUserQuestionSoundNotification.label',
  task_completion_notification_enabled:'taskCompletionNotification.label',
  sound_notification_enabled:'soundNotification.label',
  system_notification_only_when_unfocused:'systemNotificationOnlyWhenUnfocused.label',
  sound_only_when_unfocused:'soundNotification.onlyWhenUnfocused',
};

export const keys = Object.keys(notificationFields).filter(notificationKey);

export async function confirmChange(payload: string, error = 'retry') {
  const binding = window.__ccguiBinding;
  const ok = await window.__ccguiRequest?.(payload).catch(() => false);
  if (window.__ccguiBinding !== binding) return false;
  if (!ok) window.addToast?.(i18n.t('chatPreferences.' + error), 'error');
  return !!ok;
}

export function saveNotification(key: NotificationKey, enabled: boolean) {
  return confirmChange('set_' + key + ':' + JSON.stringify({[notificationFields[key]]: enabled}));
}

export function readNotifications(update: (choices: Choices) => void, failed: () => void) {
  const requestId = crypto.randomUUID();
  const outstanding = new Set(keys);
  const choices: Choices = {};
  function receive({data}: MessageEvent<unknown>) {
    if (!isRecord(data) || data.type !== 'chat_preference' || data.requestId !== requestId
      || !notificationKey(data.key) || typeof data.enabled !== 'boolean' || !outstanding.delete(data.key)) return;
    choices[data.key] = data.enabled;
    if (!outstanding.size) {
      cleanup();
      update(choices);
    }
  }
  function cleanup() {
    window.removeEventListener('message', receive);
    clearTimeout(timer);
  }
  const timer = setTimeout(() => { cleanup(); failed(); }, 10000);
  window.addEventListener('message', receive);
  for (const key of keys) {
    void window.__ccguiRequest?.('get_' + key + ':' + JSON.stringify({requestId}));
  }
  return cleanup;
}
