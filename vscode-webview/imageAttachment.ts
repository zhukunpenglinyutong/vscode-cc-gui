import type { Attachment } from '../webview/src/components/ChatInputBox/types';
import i18n from '../webview/src/i18n/config';

export function readImage(file: File | undefined, signal: AbortSignal): Promise<Attachment | null> {
  return new Promise(resolve => {
    const reader = new FileReader();
    const timer = setTimeout(() => cancel(), 30000);
    function cancel() {
      finish(null);
      reader.abort();
    }
    function finish(attachment: Attachment | null) {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      reader.onload = reader.onabort = reader.onerror = null;
      if (!signal.aborted && !attachment) window.addToast?.(i18n.t('chatPreferences.image'), 'error');
      resolve(attachment);
    }
    if (!file || signal.aborted || !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return finish(null);
    signal.addEventListener('abort', cancel, { once: true });
    reader.onabort = reader.onerror = () => finish(null);
    reader.onload = () => {
      const result = reader.result;
      const prefix = 'data:' + file.type + ';base64,';
      if (typeof result !== 'string' || !result.startsWith(prefix) || result.length === prefix.length) return finish(null);
      const id = crypto.randomUUID();
      finish({ id, data: result.slice(prefix.length), mediaType: file.type,
        fileName: file.name || id + '.' + file.type.slice(6) });
    };
    try { reader.readAsDataURL(file); } catch { finish(null); }
  });
}
