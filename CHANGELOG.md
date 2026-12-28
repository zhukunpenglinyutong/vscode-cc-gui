# Changelog

##### **2026年12月28日（v0.7.4）**

English:

- **Models and providers (#28).** Choose **Add Model** from the Codex model menu with the same validation and conflict checks as in Settings. Partial model lists no longer reset your selection or default model. Empty Claude and Codex chats pick up a new default provider on the first message, even if it’s queued. Active chats and manual provider choices stay unchanged.
- **Claude context and replies.** The meter now shows the correct 1M window for `[1m]` models previously shown as 200K. It counts cache reads and writes toward the latest prompt’s context usage, separately from turn billing (#27). Streamed replies no longer repeat or lose text around tool calls (#28). Chat history restores images only from user messages, skipping commands and summaries.
- **Editor and SDK settings.** In **Settings → Behavior**, turn on **Show CodeLens actions on selection** for the current folder. It defaults to off and respects existing overrides. Menus follow the input toolbar as the sidebar resizes. The **Claude Agent SDK** installer checks Node.js and its matching npm, including Windows installs managed by nvm, fnm or Volta. Errors identify the failed step. If detection fails, set `ccGui.nodePath` in VS Code user settings (#26).
- **Drafts and queues.** If you stop during startup checks or a send is rejected, you can retry with the original text, images, file references and Codex skills. Switching chats cancels pending image reads and file lookups. Stalled cache scans no longer block draft saves. Claude waits for `/plan` confirmation. If the switch is rejected, retry it manually to resume the queue, even after a reload.
- **Stopping and approvals.** Cancel Codex reviews or context compaction immediately during CLI checks. Failed starts no longer leave a session locked. Late replies cannot stop another turn or advance its queue. Approvals, answers and plan decisions stay with the displayed request. Withdrawn OMP choices no longer carry over. The Hooks list masks credentials in matchers without editing the file.
- **History and subtasks.** Kimi counts user messages and assistant text without loading the full transcript. It recovers missing replies from older logs, skips duplicates and preserves tool order. Codex keeps calls with the same ID in different turns and ignores plan updates after script exit. Antigravity shows verified subtasks’ progress and history, with separate results for simultaneous reports. Malformed updates leave the last valid chat visible.

中文：

- **模型与供应商（#28）。** 在 Codex 模型菜单中可直接「添加模型」，校验和冲突检查与设置页一致。模型列表不完整时，保留当前选择和默认模型。切换默认供应商后，已打开的 Claude 和 Codex 空白会话从首条消息起使用新供应商，排队发送也生效。已开始的会话和手动指定的供应商不受影响。
- **Claude 上下文与回复。** 修复 `[1m]` 模型的 1M 上下文上限误显示为 200K 的问题。上下文占用按最近一次请求计算，包含缓存读写，与整轮计费用量分开统计（#27）。工具调用前后的流式回复不再重复或缺字（#28）。重开会话时仅从用户消息恢复图片，跳过命令和压缩摘要。
- **编辑器与 SDK 设置。** 在「设置 → 行为」中可为当前文件夹开启「选中代码时显示 CodeLens 操作」。默认关闭，保留已有设置。调整侧栏大小时，下拉菜单跟随输入工具栏移动。安装或更新 **Claude Agent SDK** 时会检查 Node.js 和配套的 npm，支持识别 Windows 上由 nvm、fnm 或 Volta 管理的版本。出错时会提示失败环节。检测失败可在 VS Code 用户设置中指定 `ccGui.nodePath`（#26）。
- **草稿与队列。** 启动检查期间停止发送或发送被拒绝时，保留文字、图片、文件引用和已选的 Codex 技能供重试。切换会话会取消旧草稿的图片读取和文件路径查询。缓存扫描卡住时仍可保存草稿。Claude 会等 `/plan` 切换成功再发送下一条消息。若切换被拒绝，队列会暂停，重载页面后仍需手动重试。
- **停止与审批。** 检测 CLI 期间可立即取消 Codex 代码审查或上下文压缩。启动失败不再导致会话一直被占用。迟到的回执不会中断新一轮对话或让队列提前发送。权限确认、问题回答和计划审批只作用于当前显示的请求。OMP 撤回的选项不会带到下一道问题。Hooks 列表会隐藏匹配条件中的凭据，保留配置文件原文。
- **历史会话与子任务。** Kimi 列表只统计用户消息和助手正文，无需加载完整对话。重开旧会话时可找回遗漏的回复，跳过重复记录并保留工具调用顺序。Codex 保留不同轮次中 ID 相同的工具调用，跳过脚本退出后未执行的计划更新。Antigravity 可查看已核实归属的子任务进度和历史，同时返回的结果会分开显示。收到损坏的更新时，继续显示上一次有效的对话。

---

##### **2026年12月26日（v0.7.3）**

English:

- **Find settings with Ctrl+K or ⌘K.** Settings opens on Appearance. Click a setting’s name to preview shortcuts, sounds, tool groups or CLI update reminders without changing your preferences. Cancelling a search preserves unsaved edits. Tabs stay visible as you scroll in narrow sidebars.
- **Insert instructions while Codex is working.** Choose “Insert into the running turn” on a queued message. You can include file references and images. Messages with skills wait for the next turn. A non-image attachment blocks sending but leaves your draft intact. Confirmed insertions stay marked in history. After a reload, unconfirmed messages aren’t automatically resent. Check the thread before retrying.
- **Ask about selected code.** In trusted workspaces, use the actions above selected code in a local file to add a reference or draft a question. Disable them with `ccGui.selectionActions.enabled`. Copied local links preserve spaces and non-ASCII characters. Tool groups can start expanded even in past chats. Messages, compaction summaries and rewind points show local dates when available.
- Filter Skills by scope or enabled status and MCP servers by connection status. Expand a row in either compact list to preview it. In Codex, find MCP servers by tool name. If another window changes the configuration, the MCP editor keeps your draft and blocks the conflicting save. Collapse Hooks by event.
- Compare installed and target Claude SDK versions side by side. Updates default to the latest stable release. Rollback and removal require confirmation. The SDK page links directly to **Provider Management → CLI** for Codex. CLI update results stay visible in narrow sidebars.
- Claude keeps answers and approvals beside their requests and restores plan mode if you cancel approval during a permission change. Codex, DSH and Grok question dialogs follow your interface language. OpenCode separates reasoning from replies and marks failed tools. Antigravity pauses automatic quota checks until you sign in and retry successfully. DSH reports connection failures without starting another host. Session IDs containing line breaks are rejected on restore.

中文：

- **按 Ctrl+K 或 ⌘K 搜索设置。** 设置默认打开「外观」。点击设置项名称可试用发送快捷键、试听提示音，或预览工具分组和 CLI 更新提醒，不会改变已保存的偏好。取消搜索时保留未保存的修改。在窄侧栏中滚动设置内容时，标签栏保持可见。
- **在 Codex 回复时补充指令。** 在排队消息上选择「插入当前回合」，可一并发送文件引用和图片。含技能的消息留到下一回合发送。若附件不是图片，Codex 会提示并保留草稿。确认送达后，历史会话中也能看到插入标记。重新加载后，未确认送达的消息不会自动重发，请先核对对话再决定是否重试。
- **选中代码后直接提问。** 在受信任的工作区中，选中本地文件里的代码，即可从选区上方添加引用或起草问题。可通过 `ccGui.selectionActions.enabled` 关闭。复制本地链接会保留空格和中文。工具分组可默认展开，对历史会话同样生效。消息、压缩摘要和回溯点有时间记录时显示本地日期。
- Skills 可按作用域或启用状态筛选，MCP 服务可按连接状态筛选。两个紧凑列表都可展开条目预览。Codex 支持按工具名搜索 MCP 服务。若其他窗口修改了 MCP 配置，编辑器会保留草稿，阻止覆盖新配置。Hooks 可按事件折叠。
- Claude SDK 的已安装版本和目标版本并排显示，更新时默认选择最新稳定版，回退或卸载前需要确认。可从 SDK 页面直接前往「供应商管理 → CLI」管理 Codex。窄侧栏中也能看到 CLI 更新结果。
- Claude 的回答和审批记录紧跟对应请求，切换权限时取消审批会恢复计划模式。Codex、DSH 和 Grok 的提问对话框跟随界面语言。OpenCode 分开展示推理与回复，并标记失败的工具调用。Antigravity 需要登录时暂停自动查询额度，登录并手动重试成功后恢复。DSH 连接失败会报告原因，避免重复启动服务。拒绝恢复 ID 含换行符的会话。

---

##### **2026年12月22日（v0.7.2）**

English:

- **Choose Claude Opus 5.6 or Sonnet 5.6.** Sonnet 5.5 is the default. Saved built-in Opus 5 and Sonnet 5 selections move to 5.5. Custom model IDs stay unchanged.
- **Keep your draft when switching CLIs.** Continue editing text, file references and screenshots in the new conversation. Choosing the active CLI keeps the current chat open.
- In Settings → Usage Statistics, click **Total tokens** to cycle through abbreviations, Chinese units and full numbers. Charts and daily totals follow your saved choice. The first scan recalculates estimates with updated Claude prices.
- Each CLI keeps its own permissions after a tab reload. Startup settings retry failed reads, and late replies from previous chats no longer replace the active supplier or model list.
- Codex puts older messages in order and ignores repeated fragments. Retry an incomplete page without losing a reply in progress.
- Skills refreshes report the outcome after the scan. A failed refresh keeps the last complete list for this workspace. Codex settings and chat suggestions share that list.

中文：

- **新增 Claude Opus 5.6 和 Sonnet 5.6。** 默认使用 Sonnet 5.5。已选的内置 Opus 5 和 Sonnet 5 分别迁移到对应的 5.5 版本，自定义模型 ID 保持不变。
- **切换 CLI 时保留草稿。** 在新对话里可以继续编辑文字、文件引用和截图。再次选择当前 CLI 会保留原对话。
- 在「设置 → 使用统计」点击 **Token 总数**，可切换缩写、万/亿和完整数字。图表和每日明细会记住所选格式。首次扫描会按更新后的 Claude 价格重新估算费用。
- 重载标签页后，各 CLI 使用各自的权限。启动时读取设置失败会自动重试，旧对话迟到的回执不会覆盖当前供应商或模型列表。
- 向上翻阅 Codex 历史时，乱序分片按顺序合并，重复分片只显示一次。页面不完整时可以重试，正在生成的回复会保留。
- Skills 刷新完成后再提示结果。刷新失败时保留当前工作区上一次完整列表。Codex 设置页与输入补全共用该列表。

---

##### **2026年12月20日（v0.7.1）**

English:

- **Recover your queue.** Reopen a conversation in the same workspace to restore pending messages, attachments and file references. Resume the queue when ready. Review uncertain deliveries individually to avoid duplicate sends.
- Use `/btw` in Claude chats to ask and follow up in a separate panel. Side questions respect the model’s reasoning settings and stay out of the main transcript.
- Keep Claude replies in order across context compaction, stopping and reloads. Editing or inserting a queued message preserves the selected file paths.
- Keep thinking, text and tool calls in order in Codex and Gemini. Track context usage separately from turn totals and render mixed-direction text paragraph by paragraph.
- Review read-only diffs and undo verified Claude and Codex edits. Files with conflicting changes remain intact.
- Improve Codex CLI selection and startup errors, Windows notifications and reuse of the adjacent editor group.

中文：

- **恢复待发送的消息。** 在同一工作区重新打开会话，可恢复排队消息、附件和文件引用。恢复后由你决定何时继续发送。发送状态不明的消息需要逐条确认，避免重复发送。
- 在 Claude 聊天中输入 `/btw` 可在独立面板提问和追问。旁问遵循模型的推理设置，不写入主对话。
- Claude 压缩上下文、中途停止或重新加载后，保留分段回答的顺序。编辑排队消息或向当前任务插入说明时，保留所选文件的实际路径。
- 修复 Codex 和 Gemini 的思考、正文和工具调用顺序，区分上下文占用与整轮用量。混排不同书写方向的文字时按段落确定方向。
- 可查看只读差异，撤销已核验的 Claude 和 Codex 改动。有冲突的文件会保留当前内容。
- 改进 Codex CLI 选择和启动错误提示、Windows 通知和相邻编辑器组复用。

---

##### **2026年12月17日（v0.7.0）**

English:

✨ Conversations and code review
- **Run tasks side by side.** The primary sidebar, secondary sidebar and editor tabs keep separate conversations and drafts. Stopping a reply in one tab leaves the others running.
- **Give Claude more instructions mid-reply.** On supported Claude CLI versions, choose “Insert into the running turn” on a queued message. Its badge shows whether Claude received it in this turn, started a new one or has yet to confirm delivery.
- **Resume native Codex CLI threads.** Set the collaboration mode, approval policy and sandbox for your workspace. Open the file changes panel to review diffs and undo verified Codex edits. Files with conflicting edits are left untouched.
- **Send Markdown comments to a chat.** In a trusted workspace, select a passage, add a comment and choose a conversation. Review the quote, source location and comment in the draft before sending.
- **Find earlier answers.** Search history by title or session ID, or filter by favorites. In long Claude and Codex chats, the Question directory can find prompts on pages you haven’t loaded. Save supported conversations as Markdown or JSON.

🔧 Models, settings and usage
- **Choose a provider per conversation.** Claude Code and Codex chats can use different providers at the same time. Add custom models in provider settings to make them available in the corresponding chat picker.
- **Manage the Claude Code SDK.** Open Settings → SDK Dependencies to check the installed version or switch versions. Reload the window after installing. Offline mode only shows the installed version.
- **Review local usage.** Settings → Usage Statistics reads logs from Claude Code, Codex, Antigravity, DSH, Gemini CLI and OpenCode. Compare daily token totals and models, retry a single source or export a CSV or image. Costs are estimates and may omit models without a known price.

🐛 Fixes
- **Keep queued messages after a reload.** Recovered drafts wait for you to send them. The extension won’t automatically resend a message whose delivery is uncertain.
- **Make better use of narrow sidebars.** Provider controls adapt to the available width. The history list no longer repeats the preferences panel, and the sidebar header has a single New Chat button.

💡 Preview limits
- The VS Code build tracks JetBrains v0.7. The setup wizard, commit message generation in Source Control and history deletion remain unavailable. Use an isolated profile and separate CLI configuration directories for testing.

中文：

✨ 对话与代码评审
- **同时处理多个任务**。主侧栏、辅助侧栏和编辑器页签分别保留各自的对话和草稿。停止一个页签里的回复，其他任务仍会继续。
- **在 Claude 回复时补充指令**。使用支持此功能的 Claude CLI 时，点击排队消息旁的「插入当前回合」。消息标记会显示指令已插入本轮、已另开一轮，或仍在等待送达确认。
- **继续 Codex CLI 的原生会话**。可为工作区设置协作模式、审批策略和沙箱范围。打开「编辑」面板逐个查看文件差异，撤销已核实的 Codex 改动。遇到冲突时，文件会保持原样。
- **把 Markdown 批注发到指定对话**。在受信任的工作区中选中原文，添加批注并选择会话。原文、位置和批注会一起放入草稿，核对后再发送。
- **找回之前的回答**。按标题、会话 ID 搜索历史，或只看收藏。在 Claude 和 Codex 长对话中，「提问目录」也能搜到尚未加载的历史页。支持导出的会话可另存为 Markdown 或 JSON。

🔧 模型、设置与用量
- **为每个会话选择供应商**。Claude Code 和 Codex 的不同会话可以同时使用不同供应商。在「供应商管理」中添加自定义模型后，就能在对应工具的聊天模型列表中选择。
- **管理 Claude Code SDK 版本**。在「设置 → SDK 依赖」中查看已安装的版本或切换版本，安装后重新加载窗口即可生效。离线模式下仅可查看已安装版本。
- **查看本地使用统计**。「设置 → 使用统计」汇总 Claude Code、Codex、Antigravity、DSH、Gemini CLI 和 OpenCode 的本地日志。可对比每日 Token 用量和模型排行，单独重试某个来源，或导出 CSV 和图片。费用为估算值，可能不含缺少单价的模型。

🐛 问题修复
- **重新加载后保留排队消息**。恢复的草稿会等待你手动发送，避免在送达状态不明时重复提交。
- **改善窄侧栏布局**。供应商操作按钮会随可用宽度调整，历史列表不再重复显示偏好设置，侧栏顶部只保留一个新建对话按钮。

💡 预览版说明
- VS Code 版对应 JetBrains v0.7。设置向导、在源代码管理面板生成提交信息、删除历史会话暂未开放。试用时请分别隔离 VS Code 配置和各 CLI 的配置目录。

---

##### **2026年11月12日（v0.2.0）**

English:

✨ Features
- Update the **Claude model lineup**: add **Fable 5.2** (`claude-fable-5-2`) as the new top entry, plus **Opus 5.5** (`claude-opus-5-5`) and **Sonnet 5.5** (`claude-sonnet-5-5`), all with effort support (xhigh / max for Fable and Opus, max for Sonnet); Fable 5 is delisted and saved `claude-fable-5` selections migrate to Fable 5.2
- Update the **Codex model lineup** to match the live Codex catalog: add **GPT-6.1 Sol** (`gpt-6.1-sol`, new default for fresh sessions), **GPT-6 Sol**, **GPT-6 Luna** and **GPT-6.1 Terra**, and remove the retired **GPT-5.4** — saved `gpt-5.4` selections fall back to GPT-6.1 Sol

🔧 Improvements
- **Group the model dropdown by provider prefix** with section headers and a search box for long catalogs; OMP model roles stay selectable from the mode selector
- The input toolbar **switches to compact mode automatically when it overflows**, instead of relying on a fixed width breakpoint
- Usage statistics now price **Opus 5.5** ($4 / $20 per 1M tokens) and **Opus 5** ($5 / $25) instead of falling back to Sonnet rates

中文：

✨ 新功能
- 更新 **Claude 模型清单**：新增 **Fable 5.2**（`claude-fable-5-2`）为首位模型，并新增 **Opus 5.5**（`claude-opus-5-5`）与 **Sonnet 5.5**（`claude-sonnet-5-5`），均支持推理强度（Fable / Opus 支持 xhigh / max，Sonnet 支持 max）；Fable 5 从列表移除，已保存的 `claude-fable-5` 选择自动迁移到 Fable 5.2
- 按 Codex 官方实时目录更新 **Codex 模型清单**：新增 **GPT-6.1 Sol**（`gpt-6.1-sol`，新会话默认模型）、**GPT-6 Sol**、**GPT-6 Luna** 与 **GPT-6.1 Terra**，移除已下线的 **GPT-5.4**——已保存的 `gpt-5.4` 选择回落到 GPT-6.1 Sol

🔧 优化
- **模型下拉按供应商前缀分组**，带分组标题，模型较多时提供搜索框；OMP 模型角色改为从模式选择器中选择
- 输入工具栏 **在内容溢出时自动切换为紧凑模式**，不再依赖固定宽度断点
- 用量统计按 **Opus 5.5**（每百万 token $4 / $20）与 **Opus 5**（$5 / $25）计价，不再回落到 Sonnet 价格

---

##### **2026年9月17日（v0.1.9）**

English:

✨ Features
- Add **ZCode CLI as a new AI provider**: a persistent `zcode app-server` JSON-RPC runtime with streaming thinking deltas, merged tool-call cards, mid-turn permission-mode switching, reasoning-effort mapping, session history readback/deletion, and automatic credential resolution from the ZCode desktop client — no API key entry needed
- Add **MiniMax Code (mcode) as a new AI provider**: streaming chat via headless `minimax exec`, session resume, image attachments, full session-history readback and safe deletion, and a model picker fed from `~/.minimax/config.yaml`
- Add a native **"Auto" permission mode for Claude and Codex**: the provider-side reviewer decides first and only escalations reach the approval dialog; Codex maps it to the guarded workspace-write sandbox with on-request approval (codex-sdk ≥ 0.146.0), while headless CLI providers safely downgrade it to Default
- Give **code-review results a dedicated findings card**: verdict, category, clickable file:line links that jump into the editor, and collapsible details, localized across all 10 languages
- Add **pluggable relay usage vendors** for the plan-usage indicator: Kimi For Coding, MiniMax Coding Plan, and z.ai / bigmodel.cn hosts are matched from `ANTHROPIC_BASE_URL`, with TLS-only credential transport and a bounded hashed cache
- Support **dsh ≥ 0.1.5 hosts**: an observed modern wire dialect with browser-session cookie authentication, bidirectional mux streaming, fail-closed negotiation (never silently downgrades to unauthenticated legacy), and DoS-bounded frames
- Allow **hiding CLI providers from the provider switcher**: an eye toggle on each card in Settings → Providers → CLI removes the provider from the switcher dropdown (a hidden active provider keeps working), and the provider dropdown gains a **CLI Settings** footer entry that deep-links into that page
- Add an **open-source banner with a Star button** to the changelog dialog, and rework the **settings community section** into a social-links row — every external link opens through the VS Code system-browser bridge

🔧 Improvements
- Flatten the **model list directly into the model-config popover**: effort / 1M-context rows sit beside an inline model list, so picking a model no longer requires crossing a nested fly-out
- **Permission, AskUserQuestion, and plan-approval dialogs survive webview reloads**: per-request dialog tokens, persisted drafts, absolute deadlines, and an ordered replay with acknowledgements — stale decisions can no longer resolve superseded requests or write permission memory
- **Provider runtime lifecycle cleanup**: idle runtimes are reaped after 60s, and the ai-bridge daemon self-exits after 3 minutes fully idle
- Unify **permission-mode normalization** (legacy `autoEdit` → `acceptEdits`) and serialize per-runtime mode transitions
- Update the **model lineup**: add `claude-fable-5-1` (Fable 5.1) as the new top entry with 200K / 1M context handling and xhigh / max reasoning-effort support, add **GPT-6 Astra** (`gpt-6-astra`) above GPT-5.6 Sol, and retire **Opus 4.8** — saved `claude-opus-4-8` / `claude-opus-4-6` sessions migrate to `claude-opus-5`

🐛 Fixes
- Stop **queued chat messages from being silently dropped between turns**: dequeue+execute is now atomic, the queue is cleared on session transitions, and a plain interrupt keeps it
- Preserve **streaming thinking/text block boundaries** across lagging backend snapshots
- Make **session titles work behind relays that route by session**, and keep background task-notification results out of foreground turns
- Render **unlabeled code blocks as plain text** instead of highlight.js auto-detection guesses, and render edit-card code in the code font
- Treat the **read-tool offset as a 1-based starting line**, and preserve large images for provider aliases
- Fix **consecutive image-only sends** and quote/copy buttons overlapping message text
- Resolve CLIs installed under **Node version managers** (nvm / fnm / mise / asdf / volta / nvmd / hermes), **bun / yarn / pnpm global bins**, and the **OMP Windows native installer** (`%LOCALAPPDATA%\omp`), with an allowlisted login-shell fallback as the last resort
- Fix **`@file#L1` line references sent to pi/omp**: references are rewritten to `@file (lines N[-M])` so the mention still resolves and line info survives as prose, and a prompt starting with `@` is no longer misparsed as a CLI file argument
- Keep **OMP model roles (smol / slow / plan …) out of the model dropdown**, and hide the **runtime-provider menu entry for beta CLI providers** — only Claude and Codex support runtime provider switching
- Truncate **long file paths in tool blocks from the start** with an ellipsis prefix; show the **inline copy button on user messages only on hover**; emit each `[SESSION_ID]` exactly once across stream retries
- Stop **`<recommended_plugins>` injection from becoming Codex session titles**

中文：

✨ 新功能
- 新增 **ZCode CLI 作为 AI Provider**：持久化 `zcode app-server` JSON-RPC 运行时，支持流式 thinking 增量、合并的工具调用卡片、回合中途切换权限模式、推理强度映射、会话历史读取/删除，并自动复用 ZCode 桌面客户端的凭证——无需填写 API Key
- 新增 **MiniMax Code（mcode）作为 AI Provider**：通过无头 `minimax exec` 流式对话，支持会话续接、图片附件、完整会话历史读取与安全删除、从 `~/.minimax/config.yaml` 读取的模型选择器
- 新增 Claude 与 Codex 的原生 **「Auto」权限模式**：由 Provider 侧审查器先行裁决，只有升级请求才会弹出批准对话框；Codex 将其映射为受护栏约束的 workspace-write 沙箱 + 按需批准（要求 codex-sdk ≥ 0.146.0），无头 CLI Provider 会安全降级为 Default
- 代码审查结果新增 **专用 Findings 卡片**：结论、分类、可点击跳转到编辑器的文件:行号链接、可折叠详情，全部 10 种语言本地化
- 新增 **可插拔的中继用量查询 vendor**：根据 `ANTHROPIC_BASE_URL` 匹配 Kimi For Coding、MiniMax Coding Plan 与 z.ai / bigmodel.cn，凭证仅走 TLS 传输，缓存带哈希且有界
- 支持 **dsh ≥ 0.1.5 主机**：可观测的现代线协议方言、浏览器会话 Cookie 认证、双向 mux 流、失败即报错绝不降级为无认证旧协议的协商策略，以及防 DoS 的有界帧
- 支持 **在 Provider 切换器中隐藏 CLI Provider**：设置 → 供应商 → CLI 管理页中每张卡片新增眼睛开关（已激活的隐藏 Provider 仍可正常使用）；Provider 下拉底部新增 **CLI 设置** 深链入口
- 版本记录弹窗新增 **开源横幅与 Star 按钮**，设置页社区板块改为 **社交链接行**——所有外部链接统一走 VS Code 系统浏览器桥打开

🔧 优化
- **模型列表平铺进模型配置弹层**：推理强度 / 1M 上下文行位于内联模型列表旁，选模型不再需要穿越嵌套飞出菜单
- **权限、提问与计划批准弹窗在 webview 刷新后可恢复**：每个请求独立 dialogToken、草稿持久化、绝对截止时间、带确认的有序重放——过期的旧决策无法再解决已被取代的请求或写入权限记忆
- **Provider 运行时生命周期清理**：空闲 60 秒的运行时被回收，ai-bridge 守护进程完全空闲 3 分钟后自行退出
- 统一 **权限模式归一化**（旧值 `autoEdit` → `acceptEdits`），并按运行时串行化模式切换
- 更新 **模型清单**：新增 `claude-fable-5-1`（Fable 5.1）为首位模型，支持 200K / 1M 上下文与 xhigh / max 推理强度；Codex 侧在 GPT-5.6 Sol 之上新增 **GPT-6 Astra**（`gpt-6-astra`）；移除已下线的 **Opus 4.8**，已保存的 `claude-opus-4-8` / `claude-opus-4-6` 会话迁移到 `claude-opus-5`

🐛 修复
- 修复 **回合之间排队的聊天消息被静默丢弃**：出队与执行改为原子操作，会话切换时清空队列，普通打断保留队列
- 修复后端快照滞后时 **流式 thinking/文本块边界被吞** 的问题
- 修复 **按会话路由的中继下会话标题不生效**，后台任务通知结果不再混入前台回合
- **未标注语言的代码块按纯文本渲染**，不再交给 highlight.js 自动猜测；编辑卡片中的代码改用代码字体
- **read 工具的 offset 按 1 起始行号处理**；Provider 别名下的大图不再被压缩
- 修复 **纯图片连续发送报错** 与引用/复制按钮遮挡消息文字
- 支持解析安装在 **Node 版本管理器**（nvm / fnm / mise / asdf / volta / nvmd / hermes）、**bun / yarn / pnpm 全局 bin 目录** 以及 **OMP Windows 原生安装器**（`%LOCALAPPDATA%\omp`）下的 CLI，并以白名单登录 shell 兜底
- 修复发送给 pi/omp 的 **`@文件#L行号` 引用**：重写为 `@文件 (lines N[-M])` 使 mention 仍可解析、行号信息以文本保留；以 `@` 开头的 prompt 不再被 CLI 误当作文件参数
- **OMP 模型角色（smol / slow / plan …）不再出现在模型下拉中**；对 Beta CLI Provider **隐藏「切换运行时供应商」菜单项**——仅 Claude 与 Codex 支持运行时供应商切换
- 工具块中的 **超长文件路径改为从开头截断** 并加省略号前缀；用户消息的 **内联复制按钮改为仅悬停时显示**；流重试时每个 `[SESSION_ID]` 只发一次
- 清除 Codex 会话标题中的 **`<recommended_plugins>` 注入**

---

##### **2026年8月27日（v0.1.8）**

English:

✨ Features
- Add a **Claude plan-usage bar** in the input toolbar, colored by spend pace vs. the 5h / 7d window budget, with a worst-window warning dot; **z.ai / GLM** backends fill the same bar from the monitor quota endpoint (plan tier, stale-cache hint) instead of SDK `rate_limit_event`
- Nest **model / effort / speed / 1M context** into a compact model-config dropdown with in-viewport fly-outs and delayed submenu hover, so the input toolbar stays readable in narrow panel widths

🔧 Improvements
- Switch Claude settings startup sync to **repair-only fill-in-the-blanks**: missing provider-managed fields are added, existing user values (including per-env keys) in `~/.claude/settings.json` are never overwritten
- Signal daemon **ready before SDK preload** so extension startup / heartbeats are no longer blocked on the Claude Agent SDK import

🐛 Fixes
- Clear **model-routing env vars** (`ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_*`) in the settings override so `~/.claude/settings.json` can no longer pin every model family to one model (#1509)
- Preserve **Claude thinking-block boundaries** during streaming so independent thoughts are no longer concatenated across assistant messages
- Fix **`@file` references with spaces in the filename** on both the input and the rendered message, and preserve ordinary text between consecutive file chips (#1726)
- Preserve **existing input content** when inserting an editor selection / snippet while a stale webview selection is still non-collapsed (#1700)
- Stop **MCP stdio container leaks** by closing stdin (EOF) before signalling, and expand `${VAR}` placeholders in `.mcp.json` env from Claude settings files (#1721, #1722)
- Migrate the retired **Commit AI / Prompt Enhancer** default `claude-sonnet-4-6` to `claude-sonnet-5` on read (#1693)
- Isolate **model labels and icons by provider** so third-party catalogs whose ids collide with `claude-*` slots no longer inherit Claude mappings
- Restore **Codex subagent lifecycle and plan rendering**: isolate `update_plan` to the current turn, hide opaque spawn prompts, ignore late status responses from other sessions, and keep transient status failures retryable
- Restore **Codex 0.148+ rollout history** by indexing sessions whose user prompt is a `response_item`
- Migrate the retired **`claude-sonnet-4-7` default to `claude-sonnet-5`**; saved retired model ids now self-heal to live models on restore instead of pinning a dead model (#1678)

中文：

✨ 新功能
- 输入栏工具区新增 **Claude 套餐用量条**：按 5h / 7d 窗口的消耗节奏着色，并用最差窗口圆点提示风险；**z.ai / GLM** 后端改为从 monitor 配额接口填充同一条用量条（展示套餐档位、过期缓存提示），而不再依赖 SDK `rate_limit_event`
- 将 **模型 / 推理强度 / 速度 / 1M 上下文** 收进紧凑的模型配置下拉，子菜单限制在视口内弹出并延迟 hover 切换，窄宽度下输入工具栏仍可读

🔧 优化
- Claude 设置启动同步改为 **只补缺失字段**：仅填充缺失的供应商管理字段，永不覆盖用户在 `~/.claude/settings.json` 中的已有值（含 env 里的单个键）
- Daemon 在 SDK 预加载前先发 **ready**，扩展启动 / 心跳不再被 Claude Agent SDK 导入阻塞

🐛 修复
- 在 settings override 中清空 **模型路由环境变量**（`ANTHROPIC_MODEL` / `ANTHROPIC_DEFAULT_*`），避免 `~/.claude/settings.json` 把所有模型族钉到同一个模型（#1509）
- 流式输出中保留 **Claude thinking 块边界**，独立思考内容不再被拼接到一起
- 修复 **文件名含空格的 `@file` 引用** 在输入框与消息展示两侧被截断的问题，并保留连续文件 chip 之间的普通文本（#1726）
- 在 webview 仍残留未折叠选区时插入编辑器选区 / 片段，**不再删掉输入框已有内容**（#1700）
- 先关闭 stdin（EOF）再发信号，避免 **MCP stdio 容器泄漏**；并从 Claude settings 文件展开 `.mcp.json` env 中的 `${VAR}` 占位符（#1721、#1722）
- 读取时把已退役的 **Commit AI / Prompt Enhancer** 默认模型 `claude-sonnet-4-6` 迁移为 `claude-sonnet-5`（#1693）
- **按 provider 隔离模型标签与图标**，第三方目录里与 `claude-*` 槽位撞 id 的条目不再套用 Claude 映射
- 修复 **Codex 子代理生命周期与计划渲染**：将 `update_plan` 隔离到当前轮，隐藏不透明的 spawn prompt，忽略来自其他会话的迟到状态响应，瞬时状态失败保持可重试
- 恢复 **Codex 0.148+ rollout 历史**：索引 user prompt 为 `response_item` 的会话
- 已退役的 **`claude-sonnet-4-7` 默认模型迁移为 `claude-sonnet-5`**；恢复的退役模型 id 自动自愈为在役模型，不再钉在失效模型上（#1678）

##### **2026年8月23日（v0.1.7）**

English:
- Add DeepSeek Harness (DSH) provider: persistent daemon-hosted sessions with preset overlays, approval bridging, and full history
- Add OMP CLI provider with dedicated session/service layer and history reader
- Migrate Grok to a persistent ACP service for more stable long-running sessions
- Claude: conversation chain, message rewind, and task completion notifications
- Codex: plan parsing, plan usage tracking, and enhanced MCP admin
- Webview: subagent status panel upgrades, richer message rendering, and chat input enhancements

中文:
- 新增 DeepSeek Harness（DSH）Provider：常驻守护进程承载会话，支持预设覆盖、审批桥接与完整历史
- 新增 OMP CLI Provider：独立会话/服务层与历史读取
- Grok 迁移至常驻 ACP 服务，长会话更稳定
- Claude：会话链、消息回溯（rewind）与任务完成通知
- Codex：计划解析、计划用量统计与 MCP 管理增强
- Webview：子代理状态面板升级、消息渲染增强与输入框改进


##### **2026年8月19日（v0.1.5）**

English:
- Bump version to 0.1.5
- Fix auto-open-file: closing the setting no longer keeps auto-selecting ContextBar files
- Inject active file path into CLI providers (OpenCode / Grok / Kimi / Pi) so path questions work
- Use ContextBar chip path as send fallback when active editor is unavailable
- Track async subagents, sidechain edits, and multi-window permissions more reliably
- Allow collapsing thinking blocks during conversation
- Stop title-generation logs from leaking into chat; improve DeepSeek UX

中文:
- 版本升级到 0.1.5
- 修复关闭「发送打开的文件路径」后 ContextBar 仍自动选中文件
- CLI Provider（OpenCode / Grok / Kimi / Pi）发送时注入当前活动文件路径
- ContextBar 芯片路径作为发送回退，避免 webview 焦点丢失编辑器上下文
- 异步子代理跟踪、侧链编辑与多窗口权限稳定性改进
- 允许对话中折叠 thinking 块
- 修复标题生成日志泄漏到聊天；优化 DeepSeek UX

##### **2026年8月12日（v0.1.3）**

English:
- Bump version to 0.1.3
- Wire task completion notification setting and show an in-panel toast when a turn finishes
- Make Stop kill Grok/Kimi/OpenCode/Pi CLI children; suppress toast/sound after user abort
- Treat Codex Aborted as a quiet interrupt instead of a chat ERROR bubble
- Fix intermittent leftover chat after "new session" (cancel deferred updateMessages, hard clear, remount list)
- Open new chat panels as stacked editor tabs in the same group instead of side-by-side splits

中文:
- 版本升级到 0.1.3
- 打通任务完成通知设置：回合结束时显示面板内 toast
- Stop 可可靠终止 Grok/Kimi/OpenCode/Pi 子进程；用户主动中止后抑制完成 toast/音效
- Codex 中断按安静处理，不再弹出 ERROR 气泡
- 修复偶现「新会话仍显示旧对话」（取消延迟消息回写、强制清空、重挂载列表）
- 新页签改为同一编辑器组叠开，不再左右分屏

##### **2026年8月11日（v0.1.2）**

English:
- Bump version to 0.1.2
- Fix Grok history: restore attached images when reloading sessions
- Fix Grok session titles: prefer typed user_query over English AI generated_title (including image turns)
- Fix Grok image send: pass attachments via `--prompt-file` so the model can see images (UI no longer shows a false optimistic-only image)
- Fix tool spinners stuck pending after multi-step agent turns / stream end

中文:
- 版本升级到 0.1.2
- 修复 Grok 历史重载后用户附件图片丢失
- 修复 Grok 会话标题：优先使用用户输入原文，不再误用英文 AI 标题（含带图消息）
- 修复 Grok 发图：通过 `--prompt-file` 把附件真正传给模型（避免仅 UI 有图、模型看不到）
- 修复多步工具调用结束后转圈不消失的问题

##### **2026年8月10日（v0.1.1）**

English:
- Bump version to 0.1.1
- Fix chat toolbar selectors clipped by overflow (config / provider / mode unclickable)
- Fix revoking local settings.json authorization
- Surface Codex/Claude send failures in chat; swallow success JSON envelopes
- Fix Grok/CLI history isolation

中文:
- 版本升级到 0.1.1
- 修复底部工具栏配置/供应商/模式按钮菜单被裁切导致点不动
- 修复取消本地 settings.json 授权无效
- 发送失败在聊天区展示；成功结果 JSON 不再误入正文
- 修复 Grok/CLI 历史隔离

##### **2026年8月10日（v0.1.0）**

English:
- Bump version to 0.1.0 for Marketplace-compatible SemVer
- Clean packaging ignores (drop tests, sql.js debug builds, non-dist webview files)
- Remove personal local paths from README packaging instructions

中文:
- 版本升级到 0.1.0，符合 Marketplace 的 SemVer 要求
- 收紧打包忽略规则（排除测试、sql.js debug 构建、非 dist 的 webview 文件）
- 移除 README 打包说明中的个人本机路径

##### **2026年8月5日（v0.0.2-fix2）**

English:
- Add `enableDebugLog` setting (default off) and show Webview DevTools only when enabled
- Fix chat input drag-and-drop for files from Explorer (path references and images)
- Improve dependency detection and permission approvals

中文:
- 新增「调试日志」开关（默认关闭），仅开启时显示 Webview 开发者工具按钮
- 修复输入框拖放：支持从资源管理器拖入文件路径引用与图片
- 改进依赖检测与权限审批

##### **2026年8月4日（v0.0.1）**

English:
- Migrate JetBrains CC GUI to VS Code

中文:
- 迁移 JetBrains CC GUI 到 VSCode
