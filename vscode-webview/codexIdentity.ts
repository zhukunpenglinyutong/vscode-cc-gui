import { subscribeActiveCodexProvider } from '../webview/src/utils/runtimeProviderCapabilities';
import { isRecord } from './pageState';

export function codexSessionSupplier(event: Event) {
  const snapshot: unknown = event instanceof CustomEvent ? event.detail : undefined;
  if (!isRecord(snapshot) || snapshot.provider !== 'codex' || typeof snapshot.supplierId !== 'string'
    || typeof snapshot.bindingToken !== 'string' || !snapshot.bindingToken
    || (snapshot.busy !== undefined && typeof snapshot.busy !== 'boolean')) return;
  return { supplierId: snapshot.supplierId, busy: snapshot.busy === true };
}

/** A VS page may stay mounted across CLI logins and session replacements. */
export function subscribeCodexIdentity(refresh: (offline?: boolean) => void) {
  const unsubscribe = subscribeActiveCodexProvider(() => refresh());
  if (!window.__ccguiPageState) return unsubscribe;
  let active = true;
  const onBinding = () => {
    // Wait until pageBootstrap installs the new request revision.
    queueMicrotask(() => { if (active) refresh(); });
  };
  const onRuntime = (event: Event) => {
    const data: unknown = event instanceof CustomEvent ? event.detail : undefined;
    if (!isRecord(data)) return;
    if (data.kind === 'runtimeReset') refresh(true);
    else if (data.kind === 'runtimeReconnected') refresh(false);
    else if (isRecord(data.payload) && data.payload.method === 'account/updated') refresh();
  };
  window.addEventListener('ccgui-binding', onBinding);
  window.addEventListener('codex-runtime-event', onRuntime);
  return () => {
    active = false;
    unsubscribe();
    window.removeEventListener('ccgui-binding', onBinding);
    window.removeEventListener('codex-runtime-event', onRuntime);
  };
}
