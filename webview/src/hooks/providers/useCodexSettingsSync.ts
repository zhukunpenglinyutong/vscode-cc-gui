import { useCallback, useEffect, useRef, useState } from 'react';
import { changeAccess } from '../../../../vscode-webview/codexAccess';
import { isRecord } from '../../../../vscode-webview/pageState';
import { sendBridgeEvent } from '../../utils/bridge';
import type { PermissionMode } from '../../components/ChatInputBox/types';
import {
  expectedCodexRuntimeSettings,
  type CodexSettingsSnapshot,
} from '../modelProviderStateHelpers';
import type { UseProviderSettingsOptions } from './useProviderSettings';

type CodexRequest = Omit<CodexSettingsSnapshot, 'migrationVersion'> & { permissionMode: PermissionMode };
type ExpectedSelection = Omit<CodexRequest, 'sandboxSource'>;

/** Owns the outstanding request id and the runtime's last confirmed settings. */
export function useCodexSettingsDispatch(currentProvider: string, { addToast, t }: UseProviderSettingsOptions) {
  const [codexEffectiveSettings, setCodexEffectiveSettings] = useState<Record<string, unknown> | null>(null);
  const [codexSettingsPending, setCodexSettingsPending] = useState(false);
  const pendingCodexSettingsRequest = useRef<string | null>(null);
  const submitCodexSettings = useCallback((settings: CodexRequest) => {
    const requestId = crypto.randomUUID();
    if (window.__ccguiPageState) {
      void changeAccess('codex_update_settings:' + JSON.stringify({ requestId, settings }),
        () => addToast(t('toast.codexSettingsUpdateFailed'), 'error'));
      return;
    }
    pendingCodexSettingsRequest.current = requestId;
    setCodexSettingsPending(true);
    if (sendBridgeEvent('codex_update_settings', JSON.stringify({ requestId, settings })) === false) {
      pendingCodexSettingsRequest.current = null;
      setCodexSettingsPending(false);
      addToast(t('toast.codexSettingsDispatchFailed'), 'error');
    }
  }, [addToast, t]);

  const invalidateCodexRequest = useCallback(() => {
    pendingCodexSettingsRequest.current = null;
  }, []);

  // A previous provider's confirmation cannot describe a newly selected runtime.
  useEffect(() => {
    setCodexEffectiveSettings(null);
    invalidateCodexRequest();
    setCodexSettingsPending(false);
  }, [currentProvider, invalidateCodexRequest]);

  return {
    submitCodexSettings, invalidateCodexRequest, pendingCodexSettingsRequest,
    codexEffectiveSettings, setCodexEffectiveSettings, codexSettingsPending, setCodexSettingsPending,
  };
}

export type CodexSettingsDispatch = ReturnType<typeof useCodexSettingsDispatch>;

function settingsMatch(payload: unknown, selection: ExpectedSelection) {
  if (!isRecord(payload) || !isRecord(payload.collaborationMode)) return false;
  const sandbox = payload.sandboxPolicy;
  const sandboxType = isRecord(sandbox) ? sandbox.type : sandbox;
  const expected = expectedCodexRuntimeSettings(selection);
  return payload.collaborationMode.mode === expected.collaborationMode
    && payload.approvalPolicy === expected.approvalPolicy
    && payload.approvalsReviewer === expected.approvalsReviewer
    && (sandboxType === expected.sandboxPolicyType || sandboxType === expected.sandbox);
}

function matchingFailure(
  response: Record<string, unknown>,
  pending: CodexSettingsDispatch['pendingCodexSettingsRequest'],
  expected: ExpectedSelection,
): string | null {
  if (response.requestType !== 'codex_update_settings' || typeof response.error !== 'string'
    || !pending.current || response.requestId !== pending.current) return null;
  const values = response.requestedSettings;
  if (!isRecord(values)) return null;
  const keys = Object.entries(expected).filter(([key]) => Object.hasOwn(values, key));
  // A late failure from a previous selection must not clear the current selection's pending state.
  if (!keys.length || keys.some(([key, value]) => values[key] !== value)) return null;
  return response.error;
}

function settingsErrorKey(error: string) {
  switch (error) {
    case 'Codex runtime access is inactive':
      return 'toast.codexSettingsRuntimeInactive';
    case 'Codex app-server daemon is unavailable':
    case 'Codex bridge is unavailable':
      return 'toast.codexSettingsServiceUnavailable';
    case 'Codex settings update failed':
    case 'Codex settings update returned no acknowledgement':
      return 'toast.codexSettingsUpdateFailed';
    default:
      return null;
  }
}

/** Subscribe after the provider slices have registered their own startup callbacks. */
export function useCodexSettingsEvents(
  currentProvider: string,
  selection: ExpectedSelection,
  { setCodexEffectiveSettings, pendingCodexSettingsRequest, setCodexSettingsPending }: CodexSettingsDispatch,
  { addToast, t }: UseProviderSettingsOptions,
) {
  const { permissionMode, approvalPreset, collaborationMode, sandboxSelection } = selection;

  // Native settings acknowledgements only become effective after the app
  // server emits thread/settings/updated. Keep that boundary visible to the
  // UI so a mid-turn selection is presented as “next turn” until confirmed.
  useEffect(() => {
    const handleRuntimeEvent = (event: Event) => {
      const detail: unknown = event instanceof CustomEvent ? event.detail : null;
      if (currentProvider !== 'codex' || !isRecord(detail)) return;
      const payload = detail.payload;
      const runtimeState = isRecord(payload) ? payload.state : undefined;
      if (detail.kind === 'runtimeReset' || (detail.kind === 'runtimeStateChanged'
        && typeof runtimeState === 'string'
        && ['starting', 'initializing', 'draining', 'stopped', 'failed'].includes(runtimeState))) {
        setCodexEffectiveSettings(null);
        return;
      }
      if (detail.kind !== 'thread/settings/updated'
        || (detail.rootThreadId && detail.threadId !== detail.rootThreadId)) return;
      setCodexEffectiveSettings(isRecord(payload) ? payload : null);
      const matches = settingsMatch(payload, { permissionMode, collaborationMode, approvalPreset, sandboxSelection });
      if (matches) pendingCodexSettingsRequest.current = null;
      setCodexSettingsPending((pending) => pending && !matches);
    };
    window.addEventListener('codex-runtime-event', handleRuntimeEvent);
    return () => window.removeEventListener('codex-runtime-event', handleRuntimeEvent);
  }, [currentProvider, permissionMode, approvalPreset, collaborationMode, sandboxSelection,
    setCodexEffectiveSettings, pendingCodexSettingsRequest, setCodexSettingsPending]);

  useEffect(() => {
    const handleSettingsResponse = (event: Event) => {
      if (currentProvider !== 'codex' || !(event instanceof CustomEvent)) return;
      let detail: unknown = event.detail;
      if (typeof detail === 'string') {
        try { detail = JSON.parse(detail); } catch { return; }
      }
      if (!isRecord(detail)) return;
      if (detail.requestType === 'codex_preview_changed') {
        addToast(t('permission.codexPreviewChanged'), 'warning');
        return;
      }
      const error = matchingFailure(detail, pendingCodexSettingsRequest, {
        collaborationMode, approvalPreset, sandboxSelection, permissionMode,
      });
      if (error === null) return;
      pendingCodexSettingsRequest.current = null;
      setCodexSettingsPending(false);
      const errorKey = settingsErrorKey(error);
      addToast(errorKey ? t(errorKey) : error, 'error');
    };
    window.addEventListener('codex-interaction-response', handleSettingsResponse);
    return () => window.removeEventListener('codex-interaction-response', handleSettingsResponse);
  }, [currentProvider, permissionMode, approvalPreset, collaborationMode, sandboxSelection,
    pendingCodexSettingsRequest, setCodexSettingsPending, addToast, t]);
}
