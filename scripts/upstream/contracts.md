## 同名消息逐项核对

以下按实际入口分组。替代表示使用受限的新协议，旧载荷拒收。延期项保留旧包代码，候选不开放。证据列给出相关测试组，声明覆盖不代表每项都完成了真实 IDE 交互。

| 范围 | 路由与限制 | 测试 | 原同名声明 |
| --- | --- | --- | --- |
| 页面与对话 | PageChannel、ChatSessions | page-protocol、turn-lifecycle、session-routing | `frontend_ready`、`create_new_session`、`create_new_tab`、`tab_loading_changed`、`tab_status_changed`、`interrupt_session`、`dialog_delivery_ack`、`ask_user_question_response`、`permission_decision`、`plan_approval_response`、`send_message`、`send_message_with_attachments` |
| 历史 | PreviewHistoryHandler、HistoryHandler | history-pages-e、history-recovery-e、history-annotations-e | `load_history_data`、`deep_search_history`、`load_session`、`toggle_favorite`、`update_title` |
| 编辑器与剪贴板 | ClaudePreviewHandler、FileHandler、ClipboardHandler | preview-host、preview-resources、chat-interactions-e | `get_linkify_capabilities`、`get_editor_font_config`、`read_clipboard`、`write_clipboard`、`refresh_slash_commands`、`list_files`、`resolve_file_path`、`open_file`、`open_class`、`open_browser` |
| 渠道与模型 | ClaudePreviewHandler、CliSessionHandler、CodexRuntime | runtime-c-integration、cli-routing-f、codex-modes-integration-d | `get_cli_status`、`get_cli_models`、`get_dependency_status`、`get_context_usage`、`set_provider`、`set_model`、`set_mode`、`set_reasoning_effort`、`set_codex_fast_mode` |
| 偏好 | SettingsHandler、chatPreferenceEvents | notifications-e、basic-settings-gplus | `get_mode`、`get_ide_theme`、`get_auto_open_file_enabled`、`get_streaming_enabled`、`get_send_shortcut`、`get_thinking_enabled`、`get_permission_dialog_timeout`、`get_ui_font_config`、`get_code_font_config`、`get_ask_user_question_notification_enabled`、`set_ask_user_question_notification_enabled`、`get_task_completion_notification_enabled`、`set_task_completion_notification_enabled`、`set_sound_notification_enabled`、`set_sound_only_when_unfocused` |
| 替代 | provider_settings、provider_backup | provider-settings-gplus、provider-backup-g | `add_codex_provider`、`add_provider`、`delete_codex_provider`、`delete_provider`、`get_active_codex_provider`、`get_active_provider`、`get_codex_providers`、`get_current_codex_config`、`get_providers`、`open_file_chooser_for_cc_switch`、`preview_cc_switch_import`、`revoke_codex_local_config_authorization`、`save_imported_providers`、`sort_codex_providers`、`sort_providers`、`switch_codex_provider`、`switch_provider`、`update_codex_provider`、`update_provider` |
| 替代 | ecosystem_settings，批量导入、工具探测和市场延期 | ecosystem-plus | `add_agent`、`add_codex_mcp_server`、`add_mcp_server`、`add_prompt`、`delete_agent`、`delete_codex_mcp_server`、`delete_mcp_server`、`delete_prompt`、`delete_skill`、`enhance_prompt`、`export_agents`、`export_prompts`、`get_agents`、`get_all_skills`、`get_codex_mcp_server_status`、`get_codex_mcp_server_tools`、`get_codex_mcp_servers`、`get_commit_prompt`、`get_mcp_marketplace_sources`、`get_mcp_server_status`、`get_mcp_server_tools`、`get_mcp_servers`、`get_project_commit_prompt`、`get_prompts`、`get_selected_agent`、`import_agents_file`、`import_prompts_file`、`import_skill`、`open_skill`、`parse_copilot_mcp_config`、`save_imported_agents`、`save_imported_prompts`、`search_mcp_marketplace`、`set_commit_prompt`、`set_project_commit_prompt`、`set_selected_agent`、`toggle_codex_mcp_server`、`toggle_mcp_server`、`toggle_skill`、`update_agent`、`update_codex_mcp_server`、`update_mcp_server`、`update_prompt` |
| 替代 | chat_process、managed_sdk，旧安装协议停用 | chat-menu、managed-sdk-gplus | `check_dependency_updates`、`get_dependency_versions`、`get_node_processes`、`install_dependency`、`kill_all_orphans`、`kill_node_process`、`restart_node_daemon`、`uninstall_dependency`、`update_dependency` |
| 替代 | basic_settings、advanced_settings，试听只用宿主已保存的配置 | basic-settings-gplus、advanced-settings-plus、chat-interactions-e | `browse_code_font_file`、`browse_sound_file`、`browse_ui_font_file`、`clear_user_language`、`get_claude_cli_path`、`get_node_path`、`get_sound_notification_config`、`get_status_bar_widget_enabled`、`get_working_directory`、`set_auto_open_file_enabled`、`set_claude_cli_path`、`set_code_font_config`、`set_custom_sound_path`、`set_node_path`、`set_permission_dialog_timeout`、`set_selected_sound`、`set_send_shortcut`、`set_status_bar_widget_enabled`、`set_streaming_enabled`、`set_thinking_enabled`、`set_ui_font_config`、`set_user_language`、`set_working_directory`、`test_sound` |
| 替代 | MarkdownReviews 按当前绑定读取原生历史并保存 | markdown-reviews-e | `export_session`、`save_json`、`save_markdown` |
| 替代 | DiffService 提供只读对比，FileUndoService 核对 Claude 和 Codex 的会话与工具记录，CodexSubagents 核对父线程 | file-review、fileReview、codex-modes-d、codex-modes-integration-d、codex-history-d | `show_editable_diff`、`undo_all_file_changes`、`undo_file_changes`、`load_subagent_session`、`load_subagent_statuses` |
| 延期 | 旧历史、写文件与差异命令关闭 | preview-host、reload-evidence | `convert_to_cli_session`、`delete_input_history_item`、`delete_session`、`delete_sessions`、`delete_title`、`refresh_file`、`restart_session`、`rewind_files`、`save_dsh_settings`、`show_diff`、`show_edit_full_diff`、`show_edit_preview_diff`、`show_interactive_diff`、`show_multi_edit_diff` |
| 延期 | 其余旧协议关闭 | preview-host | `check_node_environment`、`clear_input_history`、`get_claude_plan_usage`、`get_codex_sandbox_mode`、`get_commit_ai_config`、`get_commit_generation_enabled`、`get_dsh_status`、`get_project_info`、`get_prompt_enhancer_config`、`heartbeat`、`record_input_history`、`set_codex_sandbox_mode`、`set_commit_ai_config`、`set_commit_generation_enabled`、`set_custom_model_pricing`、`set_prompt_enhancer_config`、`start_dsh_host`、`stop_dsh_host` |

## VS Code 旧入口

| 范围 | 去向 | 测试 | 原独有声明 |
| --- | --- | --- | --- |
| 保留 | 文件与语言读取 | preview-resources、basic-settings-gplus | `get_active_file`、`get_workspace_path`、`resolve_drop_paths`、`get_user_language` |
| 别名 | 限本轮中止、历史注释 | turn-lifecycle、history-annotations-e | `abort`、`toggle_favorite_session`、`update_history_title` |
| 替代 | 用量本地扫描、原生 CLI 与 SDK 管理 | usage-jobs-g、managed-sdk-gplus | `tt_detect_cli`、`tt_ensure_server`、`tt_install_cli`、`tt_proxy`、`get_usage_statistics`、`update_dependency_sdk`、`preconnect`、`reset_runtime` |
| 退役 | 拒绝旧写入及无条件成功的校验 | contracts | `delete_history_session`、`validate_codex_mcp_server`、`validate_mcp_server` |
| 退役 | VS 配置、独立偏好或暂未开放 | contracts | `get_enable_debug_log`、`set_enable_debug_log`、`get_stream_stall_timeout`、`set_stream_stall_timeout`、`get_ai_title_generation_enabled`、`set_ai_title_generation_enabled`、`get_input_history`、`get_current_claude_config`、`set_sound_notification_config` |

## 声明表外的边界

[0.7.2 同步记录](v0.7.2-review.md) 补充了动态分派的 `codex_scan_skills`。上游通过 `Stream.concat` 加入该消息，静态声明计数没有变化。

| 请求或事件 | VS Code 接收与回执 | 失败或页面切换 |
| --- | --- | --- |
| `codex_native_list_skills`、`codex_scan_skills` | CodexCatalog 将原生结果按请求号交给 `onCodexNativeData`。回退读取由 BridgeServer 交给 SlashCommandService，用 `update_dollar_commands` 回传请求号与结果 | 设置和补全共用当前目录的列表。回退扫描不能授权原生技能，失败保留上次完整显示，切换目录作废旧路径 |
| `get_mode`、`set_mode` | SettingsHandler 和 BridgeServer 通过 `mode_received` 传递渠道和权限。启动读取按缺失项重试 | 忽略其他渠道或旧页面的回执。供应商和模型读取按会话及在途请求匹配 |
| `create_new_session` | ChatSessions 仅在原工作区和目录内切换到其他渠道的新对话时向 `binding_changed` 附带 `draftToken`。页面核对代次及切换令牌 | 拒绝时保留原会话。旧队列、审批和过期的拖放结果不能跟随草稿 |
| `load_codex_history_page` | HistoryTurns 发送带请求号、页信息、序号、片数和 `serializedChars` 的 `history_part`。页面按序拼齐并验证轮次后才插入 | 相同片段只接收一次。冲突、缺片、长度不符或超时可重试，保留当前回复与滚动位置 |

[0.7.1 同步记录](v0.7.1-review.md) 对应的三个新增消息由 BridgeServer 直连处理，保留上面的历史盘点。

| 请求 | VS Code 接收与回执 | 失败或页面切换 |
| --- | --- | --- |
| `queue_recovery` | QueueRecoveryHandler 校验工作区、渠道、会话、所有者与版本。按请求号回传 `queue-recovery-response` | 保留原备份。发送状态不明的项只能单独重试 |
| `ask_side_question` | SideQuestionHandler 核对 Claude 运行时和供应商，按页回传 `onSideQuestionResult` | 超时或掉线只结束旁问，主对话不变 |
| `cancel_side_question` | 当前页的请求号映射到独立的 daemon 请求 | 关闭或重载时清理请求，拒收迟到结果 |


- 启动由 `webviewHtml`、`pageBootstrap` 和 `PageChannel` 传递资源、页标识、epoch 和 revision。先 page_open 再 frontend_ready。首次切换后旧 revision 不能写入。见 page-protocol、transition-ownership。
- 页面直连由 BridgeServer 按归属分派。评审交接、历史分页及恢复、CLI 目录、进程、用量、设置的分组回执见 [分阶段证据](v0.7-events.md)。新增加的两个 VS 声明是声音和失焦策略的读取。debug_log 只接受固定诊断标记。
- 进程控制由 DaemonPool 和各渠道运行时判断。codex_event、idle_shutdown_request 和流回放分别见 codex-runtime-d、daemon-pool、stream.integration。相同请求号不能跨页生效。
- `contracts.test.mjs` 从上表取停用的旧入口，经实际页面通道验拒收和状态不变。它不替代各渠道和新版协议的成功路径。上游额外 107 项由 [原始表](v0.7-events.md#jetbrains-独有的-107-个声明) 维护，IDE 专属 3 项和宠物 20 项不纳入产品。

### v0.7.3 的消息变化

- 新增 `retry_gemini_plan_usage`。Webview 在手动重试时发送。CliSessionHandler 只接受当前 Antigravity 绑定，按查询号返回 `updateGeminiPlanUsage`。收到需要登录的结果后暂停自动查询，成功后恢复。
- 上游新增 `retry_mcp_server`。VS 对当前 Codex 渠道用 `codex_native_mcp_status` 获取运行状态并按同名服务分组，可用 `codex_native_mcp_reload` 重载。其他渠道和缺失回执的已启用项显示未知。VS 没有 Java 的单服务重连入口。
- `steerCapabilitiesRequest` 和 `steer_message` 增加 Codex 分派。CodexRuntime 核对活动操作，CodexSteer 校验原生会话、回合和运行时标识，经 `onSteerCapabilities` 和 `onSteerReceipt` 返回。送达不明的行保留在队列，重载后的拒绝回执不触发自动发送。
- `ecosystem_settings` 对 Skills、Claude MCP 支持 `includeProject: true`，主结果为全局范围，`project` 独立返回条目、版本或错误。每次保存都只提交选中范围的版本，宿主校验工作区、渠道、范围与文件内容。未取得版本的范围禁写。
- `queue_recovery` 保留插入状态、技能与文件引用。MCP 编辑保留打开表单时的版本，刷新后不得拿旧草稿配新版本提交。选区操作走 VS Code CodeLens，提示音预览走 `test_sound`，无需新增持久化消息。

### PR #2236 的消息变化

从 v0.7.3 到 `e6f614529` 没有新增或删除消息声明。下列同名消息需要两端一起验证。

- `load_subagent_session` 与 `load_subagent_statuses` 支持当前 Antigravity 会话。HistoryHandler 将 Gemini 请求交给 GeminiSubagents。它先核对工作区、当前会话和原生 `invoke_subagent` 的返回记录。展开子会话还要核对子库的工作区。单项用 `onSubagentHistoryLoaded` 返回，批量用 `onSubagentStatusesLoaded` 回传请求号和逐项状态。页面失效、请求被替换或解绑后丢弃旧结果。子会话暂未落盘时保留运行态，不能把其他会话的数据当作补全来源。
- Claude 的 `/plan` 使用现有 `set_mode`。直接输入和排队输入都由同一条队列记录等待宿主回执。确认前不发送后续轮次，拒绝后保留原顺序并等待显式重试。页面重载后未确认的任务恢复为手动处理。Codex 的协作模式及审批仍按它自己的设置协议处理。
- `send_message` 和 `send_message_with_attachments` 继续按页和提交标识关联。拒绝时任务保留文件引用、附件和技能。流式快照先校验内容、会话和序号，通过后才提交进度。回放、前插历史和流结束不清除其他轮次的工具状态。
- daemon 的完成与输出按具体命令实例归属。重复终态、旧调用的延迟输出和延迟退出不能影响复用相同请求号的下一轮。常驻渠道在每轮重新绑定输出，保留独立的 `session_updated` 事件和 VS Code 的单轮中止。
- OMP 撤回交互会清除本轮候选项和复选状态。审批、提问和计划对话框仍按宿主分发标识核对回答与关闭。设置回调按域注册并在卸载时解除，沿用 VS Code 支持的设置和文件授权范围。

#### 追加同步至 230e23e45

- 上游新增 `get_selection_floating_toolbar`、`set_selection_floating_toolbar` 和对应的 `onSelectionFloatingToolbarChanged` 回调。VS Code 的行为页沿用 `basic_settings` 和 `selectionActionsEnabled` 字段。BasicSettingsHandler 校验页面、请求和版本，selectionActionsSetting 按绑定文件夹读取或更新 `ccGui.selectionActions.enabled`。保存后按 `basic_settings_result` 核对结果，配置改变时由 `basic_settings_changed` 通知其他页面重读。目录失效、值损坏或受限工作区不写入。
- 发送仍使用 `send_message` 和 `send_message_with_attachments`。VS Code 以匹配的 `bridge_result` 确认交接，手动停止产生的 `send_cancelled` 恢复待处理内容。共享层保留上游 `onSendPreflightResult` 兼容入口，VS Code 不重复发送确认。重绑清除旧页面的等待记录。
- `sync_loading_state` 计入正在启动的请求，确认前只查询一次。流的 `showLoading` 和 `onStreamEnd` 带原轮次标识，旧结束信号不能释放后续任务。终止前重新核对执行中的请求，权限答复只消费对应的待处理项。
- 历史分页在接受当前页面的数据且界面提交更新后才核对工具结果。无效回执或前一轮同名工具的结果不解除本轮中断标记。迟到的有效回执只撤销推断的中断，保留实际拒绝。
