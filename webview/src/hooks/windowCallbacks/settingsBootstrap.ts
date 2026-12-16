/**
 * settingsBootstrap.ts
 *
 * Handles initial configuration requests sent to the Java backend and the
 * processing of any values that arrived before the callbacks were registered
 * (stored in window.__pending* slots by main.tsx).
 */

import { sendBridgeEvent } from '../../utils/bridge';

// The ready handshake already waits for the transport and installs every
// callback. The settings queries belong to that same document, exactly once.
export function requestInitialSettings() {
  for (const event of [
    'get_linkify_capabilities', 'get_ide_theme', 'get_streaming_enabled',
    'get_send_shortcut', 'get_auto_open_file_enabled', 'get_permission_dialog_timeout',
    'get_stream_stall_timeout', 'get_user_language', 'get_active_provider',
    'get_mode', 'get_thinking_enabled', 'get_dependency_status',
  ]) sendBridgeEvent(event);
}

/**
 * Drain any pending window.__pending* values captured by main.tsx before
 * the React callbacks were registered.  Must be called after the corresponding
 * window.updateXxx / window.onXxx callbacks have been assigned.
 */
export const drainPendingSettings = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const w = window as unknown as Record<string, unknown>;

  if (w.__pendingStreamingEnabled) {
    const pending = w.__pendingStreamingEnabled as string;
    delete w.__pendingStreamingEnabled;
    window.updateStreamingEnabled?.(pending);
  }

  if (w.__pendingSendShortcut) {
    const pending = w.__pendingSendShortcut as string;
    delete w.__pendingSendShortcut;
    window.updateSendShortcut?.(pending);
  }

  if (w.__pendingAutoOpenFileEnabled) {
    const pending = w.__pendingAutoOpenFileEnabled as string;
    delete w.__pendingAutoOpenFileEnabled;
    window.updateAutoOpenFileEnabled?.(pending);
  }

  if (w.__pendingPermissionDialogTimeout) {
    const pending = w.__pendingPermissionDialogTimeout as string;
    delete w.__pendingPermissionDialogTimeout;
    window.updatePermissionDialogTimeout?.(pending);
  }

  if (w.__pendingStreamStallTimeout) {
    const pending = w.__pendingStreamStallTimeout as string;
    delete w.__pendingStreamStallTimeout;
    window.updateStreamStallTimeout?.(pending);
  }

  if (w.__pendingModeReceived) {
    const pending = w.__pendingModeReceived as string;
    delete w.__pendingModeReceived;
    window.onModeReceived?.(pending);
  }
};

/**
 * Drain any dependency-status payload that arrived before the callback was
 * registered.
 */
export const drainPendingDependencyStatus = (): void => {
  if (typeof window === 'undefined') {
    return;
  }

  const w = window as unknown as Record<string, unknown>;

  if (w.__pendingDependencyStatus) {
    const pending = w.__pendingDependencyStatus as string;
    delete w.__pendingDependencyStatus;
    window.updateDependencyStatus?.(pending);
  }
};
