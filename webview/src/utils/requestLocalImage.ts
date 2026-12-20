import { isRecord } from '../../../vscode-webview/pageState';
import { sendBridgeEvent } from './bridge';

export function requestLocalImage(path: string, onResult: (src: string | null) => void): () => void {
  const requestId = crypto.randomUUID();
  const receive = (event: Event) => {
    let reply: unknown;
    if (window.__ccguiPageState) {
      if (!(event instanceof MessageEvent)) return;
      reply = event.data;
      if (!isRecord(reply) || reply.type !== 'local_image_preview') return;
    } else if (event instanceof CustomEvent) reply = event.detail;
    if (!isRecord(reply) || reply.requestId !== requestId) return;
    finish(typeof reply.src === 'string' && /^data:image\/(png|jpeg|gif|webp);base64,/.test(reply.src) ? reply.src : null);
  };
  const eventType = window.__ccguiPageState ? 'message' : 'java-local-image-preview';
  const timer = window.setTimeout(() => finish(null), 10000);
  function cleanup() {
    window.clearTimeout(timer);
    window.removeEventListener(eventType, receive);
    window.removeEventListener('ccgui-binding', cleanup);
    window.removeEventListener('pagehide', cleanup);
  }
  function finish(value: string | null) {
    cleanup();
    onResult(value);
  }
  window.addEventListener(eventType, receive);
  window.addEventListener('ccgui-binding', cleanup);
  window.addEventListener('pagehide', cleanup);
  if (!sendBridgeEvent('preview_local_image', JSON.stringify({ requestId, path }))) finish(null);
  return cleanup;
}
