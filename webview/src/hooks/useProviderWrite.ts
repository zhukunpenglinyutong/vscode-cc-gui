import { useCallback, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { sendBridgeEvent } from '../utils/bridge';

interface Pending {
  id: string;
  timer: ReturnType<typeof setTimeout>;
  onSuccess: () => void;
}

function decodeResult(content: unknown) {
  if (typeof content !== 'string') return null;
  try {
    const value: unknown = JSON.parse(content);
    if (value && typeof value === 'object') return value;
  } catch {
    // A malformed reply cannot confirm a write. Let the timeout refresh the list.
  }
  return null;
}

/** Bind write confirmation to this component and request. Never retry a timed-out write. */
export function useProviderWrite(
  kind: 'claude' | 'codex',
  setLoading: ((value: boolean) => void) | undefined,
  onError?: (message: string) => void,
  { listenForReads = !!setLoading } = {},
) {
  const { t } = useTranslation();
  const pending = useRef<Pending | null>(null);
  const report = useRef(onError);
  report.current = onError;
  const finish = useCallback((success: boolean, message?: string) => {
    const item = pending.current;
    if (item) clearTimeout(item.timer);
    pending.current = null;
    setLoading?.(false);
    if (success) item?.onSuccess();
    else if (message) report.current?.(message);
  }, [setLoading]);

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      const type = event.data?.type;
      if (type !== 'provider_write_result' && type !== 'provider_read_error') return;
      const data = decodeResult(event.data.content);
      if (!data) return;
      const error = 'error' in data && typeof data.error === 'string' ? data.error : t('toast.operationFailed');
      if (type === 'provider_read_error') {
        if (listenForReads && !pending.current && 'kind' in data && data.kind === kind) finish(false, error);
        return;
      }
      if (!pending.current || !('requestId' in data) || data.requestId !== pending.current.id) return;
      if ('success' in data && typeof data.success === 'boolean') finish(data.success, error);
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [kind, finish, t, listenForReads]);

  useEffect(() => () => {
    if (pending.current) clearTimeout(pending.current.timer);
    pending.current = null;
  }, [kind]);

  return useCallback((event: string, payload: object, onSuccess = () => {}) => {
    if (pending.current) return false;
    const id = crypto.randomUUID();
    const timer = setTimeout(() => {
      finish(false, t('toast.operationFailed'));
      sendBridgeEvent(kind === 'claude' ? 'get_providers' : 'get_codex_providers');
    }, 15000);
    pending.current = { id, timer, onSuccess };
    setLoading?.(true);
    try {
      if (window.sendToJava && sendBridgeEvent(event, JSON.stringify({ ...payload, requestId: id }))) return true;
    } catch {
      // The webview bridge can disappear while the panel is being replaced.
    }
    finish(false, t('toast.operationFailed'));
    return false;
  }, [kind, finish, setLoading, t]);
}
