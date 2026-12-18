// Wire keys match the upstream settings actions. Native file paths and the
// remaining sound configuration are deliberately outside the preview surface.
export const notificationFields = {
  ask_user_question_notification_enabled: 'askUserQuestionNotificationEnabled',
  ask_user_question_sound_notification_enabled: 'askUserQuestionSoundNotificationEnabled',
  task_completion_notification_enabled: 'taskCompletionNotificationEnabled',
  sound_notification_enabled: 'enabled',
  system_notification_only_when_unfocused: 'systemNotificationOnlyWhenUnfocused',
  sound_only_when_unfocused: 'onlyWhenUnfocused',
} as const;

export type NotificationKey = keyof typeof notificationFields;

export function notificationKey(key: unknown): key is NotificationKey {
  return typeof key === 'string' && Object.prototype.hasOwnProperty.call(notificationFields, key);
}

export const chatPreferenceEvents = [
  'set_chat_zoom', 'set_font_size_level',
  ...Object.keys(notificationFields).flatMap(key => ['set_' + key, 'get_' + key]),
];
