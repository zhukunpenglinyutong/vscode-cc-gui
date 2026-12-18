import type { Attachment } from '../webview/src/components/ChatInputBox/types';
import { showChatError } from '../webview/src/utils/chatFeedback';

export function readDraftFile(file: File | undefined, signal: AbortSignal): Promise<Attachment | null> {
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
      if (!signal.aborted && !attachment) {
        showChatError(file && !file.type.startsWith('image/') ? 'file' : 'image');
      }
      resolve(attachment);
    }
    if (!file || signal.aborted) return finish(null);
    if (file.type.startsWith('image/') && !/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return finish(null);
    signal.addEventListener('abort', cancel, { once: true });
    reader.onabort = reader.onerror = () => finish(null);
    reader.onload = () => {
      const result = reader.result;
      const prefix = typeof result === 'string' && /^data:[^,]*;base64,/.exec(result)?.[0];
      if (typeof result !== 'string' || !prefix || result.length === prefix.length) return finish(null);
      const id = crypto.randomUUID();
      finish({ id, data: result.slice(prefix.length), mediaType: file.type || 'application/octet-stream',
        fileName: file.name || id + '.' + file.type.slice(6) });
    };
    try { reader.readAsDataURL(file); } catch { finish(null); }
  });
}
