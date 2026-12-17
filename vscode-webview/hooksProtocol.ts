import { EMPTY_HOOK_CATALOG, type HookItem, type HookSource } from '../webview/src/types/hooks';
import type { UseHookManagementReturn } from '../webview/src/components/settings/hooks/useHookManagement';
import { isRecord } from './pageState';

declare global {
  interface Window { onHookResult?: (message: unknown) => void }
}

function optional(value: unknown) {
  return value === undefined || typeof value === 'string';
}
function validBase(value: Record<string, unknown>) {
  return (value.provider === 'claude' || value.provider === 'codex')
    && (value.scope === 'GLOBAL' || value.scope === 'PROJECT' || value.scope === 'PROJECT_LOCAL')
    && typeof value.format === 'string' && typeof value.revision === 'string'
    && Array.isArray(value.validationIssues) && value.validationIssues.every(i => typeof i === 'string');
}
function item(value: unknown): value is HookItem {
  return isRecord(value) && validBase(value) && value.schemaVersion === 1
    && typeof value.sourceId === 'string' && typeof value.event === 'string'
    && typeof value.rawLocation === 'string' && typeof value.command === 'string'
    && typeof value.enabled === 'boolean' && typeof value.toggleSupported === 'boolean'
    && typeof value.managedToggleSupported === 'boolean' && typeof value.editSupported === 'boolean'
    && optional(value.matcher) && typeof value.managedKey === 'string'
    && typeof value.nativeStateRevision === 'string' && isRecord(value.extensions);
}
function source(value: unknown): value is HookSource {
  return isRecord(value) && validBase(value) && typeof value.location === 'string'
    && typeof value.exists === 'boolean' && typeof value.readOnly === 'boolean';
}

export function receiveHooks(manager: UseHookManagementReturn, value: unknown) {
  if (!isRecord(value)) return;
  const { requestId, success, errorCode, event, items, sources } = value;
  if (typeof requestId !== 'string' || typeof success !== 'boolean') return;
  if (event === 'get_hooks') {
    if (!success) {
      manager.updateHooks({ ...EMPTY_HOOK_CATALOG, requestId }, 'READ_FAILED');
    } else if (Array.isArray(items) && items.every(item) && Array.isArray(sources) && sources.every(source)) {
      manager.updateHooks({ ...EMPTY_HOOK_CATALOG, requestId, readOnly: false, items, sources });
    }
    return;
  }
  if (!optional(errorCode)) return;
  const { location, revision, backupPath, backupDirectory, content, sourceId, enabled } = value;
  const result = { requestId, success, errorCode };
  if (event === 'toggle_hook') {
    if (!success) manager.updateHookToggleResult?.(result);
    else if (typeof location === 'string' && typeof sourceId === 'string' && typeof enabled === 'boolean') {
      manager.updateHookToggleResult?.({ ...result, location, sourceId, enabled });
    }
    return;
  }
  const apply = event === 'get_hook_source' ? manager.updateHookSource
    : event === 'save_hook_source' || event === 'restore_hook_source' ? manager.updateHookMutationResult : undefined;
  if (!success) apply?.(result);
  else if (typeof location === 'string' && typeof revision === 'string' && typeof content === 'string'
    && optional(backupPath) && optional(backupDirectory)) {
    apply?.({ ...result, location, revision, content, backupPath, backupDirectory });
  }
}
