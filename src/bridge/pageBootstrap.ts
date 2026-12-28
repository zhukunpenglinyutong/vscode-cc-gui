// Runs before the Webview bundle. The host chooses the panel identity. Only
// the document counter survives a page reload, never a pending send/decision.
export const callbackNames = [
  '__onBrowseSoundResult',
  'addArtifactReview',
  'setArtifactReviewTarget',
  'setMarkdownReviewConfig',
  'addErrorMessage',
  'addToast',
  'agentImportPreviewResult',
  'agentImportResult',
  'agentOperationResult',
  'applyBackendTabState',
  'applyIdeaLanguageConfig',
  'applyUiFontConfig',
  'applyCodeFontConfig',
  'codexMcpServerAdded',
  'codexMcpServerDeleted',
  'codexMcpServerToggled',
  'codexMcpServerUpdated',
  'codexMcpValidateResult',
  'forceCloseAskUserQuestionDialog',
  'forceClosePermissionDialog',
  'forceClosePlanApprovalDialog',
  'insertCodeSnippetAtCursor',
  'mcpValidateResult',
  'nodeProcessKillResult',
  'onBrowseCodeFontFileResult',
  'onBrowseUiFontFileResult',
  'onClipboardRead',
  'onCliUpdateCheck',
  'onCliUpdateInstall',
  'onCodeFontConfigReceived',
  'onCodexRuntimeEvent',
  'onCodexWorkspaceDiff',
  'onCodexNativeData',
  'updateCodexSubscriptionQuota',
  'onCodexInteractionResponse',
  'onContextUsageError',
  'onConversionResult',
  'onDropPathsResolved',
  'onEditorFontConfigReceived',
  'onExportSessionData',
  'onFilePathResolved',
  'onIdeThemeReceived',
  'onIdeThemeChanged',
  'onRewindResult',
  'onSdkLoaded',
  'onSessionSuppliers',
  'onCompactionBoundary',
  'onUsageUpdate',
  'onSideQuestionResult',
  'onHookResult',
  'onSelectedAgentChanged',
  'onSelectedAgentReceived',
  'onStreamStart',
  'onStreamEnd',
  'onContentDelta',
  'onThinkingDelta',
  'onBlockReset',
  'setSessionId',
  'onStreamingHeartbeat',
  'onSubagentHistoryLoaded',
  'onSubagentStatusesLoaded',
  'onTaskEvent',
  'onTokenTrackerResponse',
  'onUiFontConfigReceived',
  'onUsageExport',
  'onUsageStatistics',
  'promptImportPreviewResult',
  'promptImportResult',
  'promptOperationResult',
  'setCliModels',
  'sessionTransitionStarted',
  'sessionTransitionFailed',
  'clearMessages',
  'historyLoadComplete',
  'receiveHistoryDirectory',
  'updateStartupHistoryLoadState',
  'onSteerCapabilities',
  'onSteerReceipt',
  'onInterTurnMessage',
  'onClaudeFollowUpActivity',
  'restoreSessionTitle',
  'showAskUserQuestionDialog',
  'showContextUsageDialog',
  'showError',
  'showLoading',
  'showPermissionDialog',
  'showPlanApprovalDialog',
  'showSuccess',
  'updateAiTitleGenerationEnabled',
  'updateClaudeCliPath',
  'updateClaudeConfigDir',
  'updateCliStatus',
  'updateGeminiIdleReapMinutes',
  'updateGeminiPlanUsage',
  'updateGrokPlanUsage',
  'updateOmpPlanUsage',
  'onOmpApprovalModeReceived',
  'updateCodexSandboxMode',
  'updateCommitAiConfig',
  'updateCommitGenerationEnabled',
  'updateCommitPrompt',
  'updateCopilotImportPreview',
  'updateCurrentClaudeConfig',
  'updateDshStatus',
  'updateEnableDebugLog',
  'updateEnhancedPrompt',
  'updateGlobalPrompts',
  'updateInputHistory',
  'updateLinkifyCapabilities',
  'updateMcpMarketplaceEntries',
  'updateMcpMarketplaceSources',
  'updateMcpServerTools',
  'updateMessages',
  'updateNodePath',
  'updateNodeProcesses',
  'updatePermissionDialogTimeout',
  'updateProjectCommitPrompt',
  'updateProjectInfo',
  'updateProjectPrompts',
  'updatePromptEnhancerConfig',
  'updateSessionTitle',
  'updateStatusBarWidgetEnabled',
  'updateStreamStallTimeout',
  'updateWorkingDirectory',
] as const;

export const pageBootstrap = `
        const vscode = acquireVsCodeApi();
        window.__ccguiPageState = { getState: () => vscode.getState(), setState: value => vscode.setState(value) };
        const state = vscode.getState() || {};
        const epoch = Number.isSafeInteger(state.ccguiEpoch) ? state.ccguiEpoch + 1 : 1;
        vscode.setState({ ...state, ccguiEpoch: epoch });
        window.__ccguiBinding = state.ccguiPanel === window.__CCGUI_DRAFT_CACHE_KEY__ ? state.ccguiBinding || 1 : 1;
        const pending = new Map();
        const queue = [];
        let sequence = 0;
        let revision, turnId;
        let ready = false;
        let closed = false;
        function send(payload, requestId) {
          if (closed || typeof payload !== 'string') return false;
          const message = { type: 'bridge', epoch, revision, turnId, payload, requestId };
          if (payload === 'frontend_ready' || payload === 'frontend_ready:') {
            if (ready) return true;
            ready = true;
            vscode.postMessage(message);
            for (const item of queue.splice(0)) {
              if (!item.requestId || pending.has(item.requestId)) vscode.postMessage(item);
            }
          } else if (!ready) queue.push(message);
          else vscode.postMessage(message);
          return true;
        }
        function settle(id, success, code) {
          const entry = pending.get(id);
          if (!entry) return;
          pending.delete(id);
          clearTimeout(entry.timeout);
          entry.resolve({ success, code: typeof code === 'string' ? code : undefined });
        }
        window.__ccguiRequestResult = payload => new Promise(resolve => {
          const id = String(++sequence);
          const timeout = setTimeout(() => settle(id, false), 30000);
          pending.set(id, { resolve, timeout });
          try {
            if (!send(payload, id)) settle(id, false);
          } catch { settle(id, false); }
        });
        window.__ccguiRequest = payload => window.__ccguiRequestResult(payload).then(result => result.success);
        window.sendToJava = payload => send(payload);
        window.addEventListener('pagehide', () => {
          closed = true;
          queue.length = 0;
          for (const id of pending.keys()) settle(id, false);
        });
        window.addEventListener('focus', () => vscode.postMessage({ type: 'focus', epoch }));
        const allowed = new Set(${JSON.stringify(callbackNames)});
        // Map postMessage type → window function name (matches Java plugin convention)
        const TYPE_TO_FN = {
          'providers_updated':             'updateProviders',
          'active_provider_updated':       'updateActiveProvider',
          'update_dependency_status':      'updateDependencyStatus',
          'dependency_update_available':   'dependencyUpdateAvailable',
          'update_streaming_enabled':      'updateStreamingEnabled',
          'update_send_shortcut':          'updateSendShortcut',
          'update_auto_open_file_enabled': 'updateAutoOpenFileEnabled',
          'update_thinking_enabled':       'updateThinkingEnabled',
          'mode_received':                 'onModeReceived',
          'workspace_path':                'onWorkspacePath',
          'node_environment_status':       'nodeEnvironmentStatus',
          'dependency_install_progress':   'dependencyInstallProgress',
          'dependency_install_result':     'dependencyInstallResult',
          'dependency_uninstall_result':   'dependencyUninstallResult',
          'dependency_versions_loaded':    'dependencyVersionsLoaded',
          'import_preview_result':         'import_preview_result',
          'backend_notification':          'backend_notification',
          // Streaming
          'stream_start':    'onStreamStart',
          'stream_end':      'onStreamEnd',
          'content_delta':   'onContentDelta',
          'thinking_delta':  'onThinkingDelta',
          'block_reset':     'onBlockReset',
          'session_id':      'setSessionId',
          'message_data':    'onMessage',
          'turn_messages':   'onTurnMessages',
          'send_error':      'onSendError',
          'usage_data':      'onUsage',
          'usage_update':    'onUsageUpdate',
          // Active file context
          'add_selection_info':   'addSelectionInfo',
          'clear_selection_info': 'clearSelectionInfo',
          'undo_file_result':            'onUndoFileResult',
          'undo_all_file_result':        'onUndoAllFileResult',
          // File reference
          'file_list_result':     'onFileListResult',
          // MCP
          'update_mcp_servers':         'updateMcpServers',
          'update_mcp_server_status':   'updateMcpServerStatus',
          'update_mcp_server_tools':    'updateMcpServerTools',
          'update_codex_mcp_servers':   'updateCodexMcpServers',
          'update_codex_mcp_server_status': 'updateCodexMcpServerStatus',
          'update_codex_mcp_server_tools': 'updateCodexMcpServerTools',
          // Usage statistics
          'update_usage_statistics':    'updateUsageStatistics',
          // Claude plan usage (rate_limit_event / z.ai quota snapshot)
          'update_claude_plan_usage':   'updateClaudePlanUsage',
          // Prompts
          'update_prompts':             'updatePrompts',
          'update_agents':              'updateAgents',
          'update_codex_providers':     'updateCodexProviders',
          'update_active_codex_provider': 'updateActiveCodexProvider',
          'update_current_codex_config':  'updateCurrentCodexConfig',
          // Skills
          'update_skills':              'updateSkills',
          'skill_import_result':        'skillImportResult',
          'skill_delete_result':        'skillDeleteResult',
          'skill_toggle_result':        'skillToggleResult',
          // Slash commands
          'update_slash_commands':       'updateSlashCommands',
          'update_dollar_commands':      'updateDollarCommands',
          // History
          'history_data':               'setHistoryData',
          'delete_history_session_result': 'onHistoryDeleteResult',
          'delete_history_sessions_result': 'onHistoryDeleteResult',
          'session_messages':           'onSessionMessages',
          // Sound
          'update_ask_user_question_notification_enabled': 'updateAskUserQuestionNotificationEnabled',
          'update_task_completion_notification_enabled': 'updateTaskCompletionNotificationEnabled',
          'update_sound_notification_config': 'updateSoundNotificationConfig',
        };
        window.addEventListener('message', function(event) {
          const msg = event.data;
          if (closed || !msg || typeof msg.type !== 'string') return;
          if (msg.epoch !== undefined && msg.epoch !== epoch) {
            event.stopImmediatePropagation?.();
            return;
          }
          if (msg.type === 'binding_changed' && Number.isSafeInteger(msg.generation)) {
            revision = msg.revision;
            const changed = window.__ccguiBinding !== msg.generation;
            window.__ccguiBinding = msg.generation;
            vscode.setState({ ...vscode.getState(), ccguiPanel: window.__CCGUI_DRAFT_CACHE_KEY__, ccguiBinding: msg.generation });
            if (changed) window.dispatchEvent(new CustomEvent('ccgui-binding', {
              detail: { generation: msg.generation, draftToken: msg.draftToken }
            }));
          }
          if (msg.type === 'turn_changed') {
            turnId = msg.turnId;
            window.dispatchEvent(new CustomEvent('ccgui-turn', { detail: { turnId } }));
            return;
          }
          if (msg.type === 'binding_changed') {
            turnId = undefined;
            revision = msg.revision;
            if (ready) window.dispatchEvent(new CustomEvent('ccgui-turn', { detail: { turnId } }));
            return;
          }
          if (msg.type === 'workspace_changed') {
            window.dispatchEvent(new Event('ccgui-workspace-changed'));
            return;
          }
          if (msg.type === 'bridge_result') {
            if (msg.success && Number.isSafeInteger(msg.nextRevision) && pending.has(msg.requestId)) {
              revision = msg.nextRevision;
              turnId = undefined;
            }
            settle(msg.requestId, msg.success === true, msg.code);
            return;
          }
          if (msg.type === 'history_title') {
            window.dispatchEvent(new CustomEvent('ccgui-history-title', { detail: msg }));
            return;
          }
          if (msg.type === 'history_window' || msg.type === 'history_part') {
            window.dispatchEvent(new CustomEvent('ccgui-history', { detail: msg }));
            return;
          }
          if (msg.type === 'queue-recovery-response' || msg.type === 'session-suppliers-refresh') {
            window.dispatchEvent(new CustomEvent(msg.type, { detail: msg.detail }));
            return;
          }
          if (msg.type === 'callback') {
            if (allowed.has(msg.name) && Array.isArray(msg.args) && typeof window[msg.name] === 'function') {
              window[msg.name](...msg.args);
            }
            return;
          }
          // Try direct window function first
          const fnName = Object.hasOwn(TYPE_TO_FN, msg.type) ? TYPE_TO_FN[msg.type] : undefined;
          // session_messages: buffer if handler not ready yet
          if (msg.type === 'session_messages') {
            var smFnExists = typeof window[fnName] === 'function';
            if (smFnExists) {
              window[fnName](msg.content);
            } else {
              console.log('[PANEL] session_messages: handler not ready, buffering');
              window.__pendingSessionMessages = msg.content;
            }
            return;
          }
          if (fnName) {
            // import_preview_result and backend_notification use CustomEvent dispatch
            if (msg.type === 'import_preview_result' || msg.type === 'backend_notification') {
              let detail = msg.content;
              try { detail = JSON.parse(msg.content); } catch(e) {}
              window.dispatchEvent(new CustomEvent(msg.type, { detail }));
              return;
            }
            // history_data needs parsed object
            if (msg.type === 'history_data') {
              let data = msg.content;
              try { data = JSON.parse(msg.content); } catch(e) {}
              if (typeof window[fnName] === 'function') { window[fnName](data); }
              return;
            }
            if (typeof window[fnName] === 'function') {
              if (msg.type === 'mode_received') window[fnName](msg.content, msg.provider);
              else window[fnName](msg.content);
              return;
            }
            // Handler not registered yet — buffer streaming lifecycle events so they
            // are not lost during the React app mount race on first query.
            var PRE_MOUNT_BUFFERABLE = {stream_start:1,content_delta:1,thinking_delta:1,block_reset:1,stream_end:1,send_error:1,session_id:1,message_data:1,usage_update:1,usage_data:1,turn_messages:1};
            if (!ready && PRE_MOUNT_BUFFERABLE[msg.type]) {
              if (!window.__preMountStreamBuffer) window.__preMountStreamBuffer = [];
              window.__preMountStreamBuffer.push({fn: fnName, data: msg.content});
              console.log('[CCG:bridge] pre-mount buffered', msg.type, '(total:', window.__preMountStreamBuffer.length, ')');
              return;
            }
          }
          // Fallback: __ccg_cb_ mechanism
          const cb = window['__ccg_cb_' + msg.type];
          if (cb) cb(msg.content);
        });
        window.__registerCallback = function(event, cb) {
          window['__ccg_cb_' + event] = cb;
        };
        vscode.postMessage({ type: 'page_open', epoch });
`;
