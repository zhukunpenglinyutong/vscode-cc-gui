import { cliEnabled } from '../../cli/cliTools';
import * as vscode from 'vscode';
import { chatPreferenceEvents } from '../chatPreferences';
import { isSend, type ChatBinding } from '../services/ChatSessions';
import { canRequestUltracode, trustedClaudeDirectory } from '../services/ClaudeRuntime';
import { claudeConfigOverride } from '../services/claudeConfigDirectory';
import type { BridgeMessage } from '../types';
import { callWindowArgs, callWindowFunction } from './helpers';
import { rejectContextUsage } from './ContextUsageHandler';
import { cliCatalogRequest } from './CliModelsHandler';

const shared = new Set([
  'frontend_ready', 'create_new_session', 'create_new_tab', 'tab_loading_changed', 'tab_status_changed',
  'sync_loading_state', 'sync_completion_title', 'history_dom_committed', 'history_render_complete',
  'interrupt_session', 'abort', 'dialog_delivery_ack', 'get_workspace_path', 'get_linkify_capabilities',
  'get_dependency_status', 'get_ide_theme', 'get_user_language', 'get_auto_open_file_enabled',
  'get_streaming_enabled', 'get_mode', 'get_send_shortcut', 'get_thinking_enabled',
  'get_editor_font_config', 'get_permission_dialog_timeout', 'get_ui_font_config', 'get_code_font_config',
  'get_active_file', 'read_clipboard', 'write_clipboard', 'debug_log',
]);
const trusted = new Set([
  'refresh_slash_commands', 'list_files', 'resolve_file_path', 'resolve_drop_paths',
  'open_file', 'open_class', 'show_editable_diff', 'get_context_usage', 'steerCapabilitiesRequest', 'steer_message',
  'permission_decision', 'ask_user_question_response', 'plan_approval_response', 'load_session',
]);

export function restoreClaudeOptions(binding: ChatBinding) {
  callWindowFunction(binding.page.view, 'applyBackendTabState', {
    provider: binding.provider, model: binding.model, permissionMode: binding.mode,
    reasoningEffort: binding.effort, claudeUltracode: binding.claudeUltracode ?? false,
  });
}

/** Only shared, adapted commands reach B's dispatcher. Page options never
 * write global preferences, even if sent from a modified Webview. */
export function previewRoute(message: BridgeMessage, binding: ChatBinding, cli: string,
  running: boolean): 'dispatch' | boolean {
  const { event, content, confirmed } = message;
  const cliOnly = cliEnabled(binding.provider);
  if (event === 'get_cli_status') return trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted)
    ? 'dispatch' : false;
  if (chatPreferenceEvents.includes(event)) return confirmed ? 'dispatch' : false;
  if (event === 'test_sound') return confirmed && !content ? 'dispatch' : false;
  if (event === 'preview_local_image' || event === 'open_browser_external') return 'dispatch';
  if (binding.provider === 'codex') {
    if (event === 'set_provider') return content === 'codex';
    if (event === 'set_mode') return content === binding.mode;
    if (event === 'set_codex_fast_mode' && (content === 'fast' || content === 'normal')) {
      binding.codexFastMode = content;
      return true;
    }
    if (!shared.has(event) && !['open_browser','load_session',
      'open_file','open_class','list_files','resolve_file_path','resolve_drop_paths','refresh_slash_commands'].includes(event)) return false;
  }
  if (event === 'sync_loading_state' && !content) {
    // A pending daemon reservation already owns the turn before its first output.
    callWindowArgs(message.webview, 'showLoading', [running]);
    return true;
  }
  if (event === 'interrupt_session' || event === 'abort') return message.turnId ? 'dispatch' : false;
  if (shared.has(event)) return 'dispatch';
  if (event === 'open_browser') return /^https?:\/\//i.test(content) ? 'dispatch' : false;
  if (cliOnly) {
    if (!trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted)) return false;
    if (event === 'get_cli_models') return cliCatalogRequest(content)?.provider === binding.provider ? 'dispatch' : false;
    if (isSend(event)) return confirmed ? 'dispatch' : false;
    return trusted.has(event) && !['steerCapabilitiesRequest','steer_message','get_context_usage','plan_approval_response'].includes(event)
      ? 'dispatch' : false;
  }
  if (event === 'set_provider') return content === 'claude';
  if (event === 'set_model' && /^[^\s\x00-\x1F]{1,256}$/.test(content)) {
    binding.model = content;
    return true;
  }
  if (event === 'set_mode' && ['default','acceptEdits','autoEdit','auto','plan','bypassPermissions'].includes(content)) {
    if (running && content !== binding.mode) {
      restoreClaudeOptions(binding);
      return false;
    }
    binding.mode = content;
    return true;
  }
  if (event === 'set_reasoning_effort' && ['low','medium','high','xhigh','max'].includes(content)) {
    binding.effort = content;
    return true;
  }
  if (event === 'set_claude_ultracode' && confirmed && (content === 'false' || (content === 'true' && canRequestUltracode(cli)))) {
    binding.claudeUltracode = content === 'true';
    return true;
  }
  if (event === 'get_claude_config_dir') {
    callWindowFunction(message.webview, 'updateClaudeConfigDir', { path: claudeConfigOverride() ?? '' });
    return true;
  }
  if (!trustedClaudeDirectory(binding.workspace, binding.cwd, vscode.workspace.isTrusted)) {
    if (event === 'get_context_usage') rejectContextUsage(message);
    if (isSend(event)) callWindowArgs(message.webview, 'addToast',
      ['Open a trusted workspace and check the chat working directory.', 'error']);
    return false;
  }
  if (event === 'update_title' || event === 'update_history_title') return confirmed ? 'dispatch' : false;
  if (event === 'undo_file_changes' || event === 'undo_all_file_changes') {
    return binding.provider === 'claude' && confirmed && !running ? 'dispatch' : false;
  }
  if (event === 'load_history_data' || event === 'deep_search_history') return content === 'claude' ? 'dispatch' : false;
  return trusted.has(event) || (isSend(event) && confirmed) ? 'dispatch' : false;
}
