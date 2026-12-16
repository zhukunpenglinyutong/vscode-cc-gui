import { isRecord } from './pageState';
import type { CodexSettingsSnapshot } from '../webview/src/hooks/modelProviderStateHelpers';

type Scope = Omit<CodexSettingsSnapshot, 'migrationVersion'> & { permissionMode: string };
interface Access {
  selection: Scope;
  effective?: string;
  blocked: boolean;
  pending: boolean;
}

const initial: Access = {
  selection: { permissionMode: 'default', collaborationMode: 'default', approvalPreset: 'request',
    sandboxSelection: 'workspace-write', sandboxSource: 'default' },
  blocked: false, pending: false,
};
let snapshot = initial;
const listeners = new Set<() => void>();

function validScope(value: unknown): value is Scope {
  if (!isRecord(value)) return false;
  const { permissionMode, collaborationMode, approvalPreset, sandboxSelection, sandboxSource } = value;
  return typeof permissionMode === 'string' && ['default', 'plan', 'acceptEdits', 'auto', 'bypassPermissions'].includes(permissionMode)
    && (collaborationMode === 'default' || collaborationMode === 'plan')
    && typeof approvalPreset === 'string' && ['request', 'auto', 'sandboxed-auto', 'full-access'].includes(approvalPreset)
    && typeof sandboxSelection === 'string' && ['read-only', 'workspace-write', 'danger-full-access'].includes(sandboxSelection)
    && typeof sandboxSource === 'string' && ['default', 'user', 'migrated', 'native'].includes(sandboxSource);
}

function publish(state: Access) {
  snapshot = state;
  listeners.forEach(notify => notify());
}

function receive(event: Event) {
  if (!(event instanceof CustomEvent)) return;
  let value: unknown = event.detail;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch { return; }
  }
  if (!isRecord(value) || !validScope(value.selection)
    || (value.requestType !== 'codex_mode_snapshot' && value.requestType !== 'codex_update_settings')) return;
  const fields = isRecord(value.effective)
    ? [value.effective.collaborationMode, value.effective.approvalPolicy, value.effective.approvalsReviewer, value.effective.sandbox] : [];
  const effective = fields.length && fields.every(field => typeof field === 'string') ? fields.join(' · ') : undefined;
  publish({ selection: value.selection, effective, blocked: value.blocked === true, pending: snapshot.pending });
}

const reset = () => publish(initial);
export const accessSnapshot = () => snapshot;
export function subscribeAccess(notify: () => void) {
  if (!window.__ccguiPageState) return () => {};
  if (!listeners.size) {
    window.addEventListener('ccgui-binding', reset);
    window.addEventListener('codex-interaction-response', receive);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (!listeners.size) {
      window.removeEventListener('ccgui-binding', reset);
      window.removeEventListener('codex-interaction-response', receive);
      snapshot = initial;
    }
  };
}

// The page's bridge promise settles timeouts and unloads. It never promotes
// requested values: only the owning host's queued revision can select a mode.
export async function changeAccess(payload: string, failure: () => void) {
  if (snapshot.pending) return failure();
  const generation = window.__ccguiBinding;
  publish({ ...snapshot, pending: true });
  const accepted = await window.__ccguiRequest?.(payload).catch(() => false);
  if (window.__ccguiBinding !== generation || !listeners.size) return;
  publish({ ...snapshot, pending: false });
  if (!accepted) failure();
}
