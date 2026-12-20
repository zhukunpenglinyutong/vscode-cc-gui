import i18n from 'i18next';

// main.tsx initializes the shared instance. Importing the React initializer
// from bridge helpers would load every locale before the app starts.
export function showChatError(kind: 'retry' | 'link' | 'image' | 'file') {
  const message = kind === 'file'
    ? i18n.t('common.error') + ' · ' + i18n.t('chat.addAttachment')
    : i18n.t('chatPreferences.' + kind);
  window.addToast?.(message, 'error');
}
