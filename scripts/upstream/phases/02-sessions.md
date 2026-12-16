# 02 · B 隔离会话，统一消息收发

2026-12-16 · B1–B4 已提交，候选包待人工验收 · [离线自测](../verify-sessions.md) · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**验收目标**。继续用 A 的旧界面，让侧栏和编辑器页同时工作。用户切焦点、新建、停止、关闭或重载一页时，另一页的文字、附件、模型、队列和审批始终保持正确。

依赖 [A 的检查与数据保护](01-baseline.md)。保留 A 的可安装包，从已验证的 A 提交开始集成开发。本阶段不导入上游快照、不替换渠道运行时、不实现历史分页。A 的删除、撤销与配置回执也要经过新路由。

## 先建立一份可复现的失败样例

用可控的 Webview 和进程输出调用真实分发入口。P 页用 Claude，Q 页用 Codex，发送同一段文字，附件不同。挂起 P 的审批，切到 Q，创建新会话，再投递 P 的标题、正文和结束回调。核对每个窗口收到的消息与内部待办列表。[并发路由](../../session-routing.test.mjs)和[审批联测](../../session-dialog-integration.test.mjs)均走宿主入口。测试仅控制传输顺序，不复制路由判断。

## 本地提交

### B1 · `refactor: track chat ownership per webview and session`

- [x] 从 `src/panel.ts` 的绑定、激活、销毁入口追踪到 `src/bridge.ts` 的 `registerWebview`、`unregisterWebview` 和 `_resolveWebview`。把面板身份和当前焦点分开，由宿主生成稳定标识。隐藏不等于关闭。
- [x] 把工作区、运行渠道、所选模型、当前会话与代次按面板保存。每次发送冻结本轮参数，将 requestId 关联到绑定。页面提供的标识不能决定跨页路由。
- [x] 原 `_handleCreateNewSession` 收拢到 `_transition`，只清理本页旧绑定。发往已关闭会话的消息不可兜底发给激活页。主题等明确的全局事件允许广播。

通过条件是给 P 新建会话不会清掉 Q 的请求、标题或用量。命令面板仍把新操作发给用户当前选中的目标页。

### B2 · `feat: handle page readiness and typed callback delivery`

- [x] 在 `src/bridge/MessageDispatcher.ts`、`src/bridge/handlers/WindowEventHandler.ts`、`src/bridge/handlers/helpers.ts` 和页面入口定义受支持的请求、参数、成功/拒绝及超时行为。保留现有字符串入口，确保内容中的冒号、换行、Unicode 不被截断。
- [x] 新通道按允许的函数名和参数数组分发，能传 0、1 或多个参数。旧页面只走原兼容路径，同一事件不得同时投两套回调。未知请求要明确失败并能恢复输入状态。
- [x] 区分页面 ready 与运行时 ready。支持 `sync_loading_state`、`sync_completion_title`，记录 `history_dom_committed`、`history_render_complete` 的实际消费者。仅用于 JCEF 重绘的部分应注明豁免。

通过条件是同一页面重复 ready 不导致重复发送，旧页面迟到的回执不修改新页面，多参数顺序和空值保持一致。

### B3 · `fix: reject stale stream events and route cancellation to the owning turn`

- [x] 对照 `src/bridge.ts` 的 `_sendToBridge`、`_handleDaemonLine`、`SessionHandler.ts` 及 `webview/src/hooks/windowCallbacks/`。约束发送、接受、输出、停止、终态及重试的状态转换。
- [x] 区分切换会话与停止一轮。接受切换后旧回调失效，拒绝切换保留原会话。旧结束事件无法结束下一轮。允许本轮有效的同序号修订。
- [x] 保留旧 daemon 按请求取消。给 C 留出进程控制接口，支持中断等待上下文的发送。未确认接收的消息保持可编辑，不因 ready 或模型刷新重复发送。

### B4 · `fix: replay pending dialogs only for the active binding`

- [x] 核对 `src/bridge/services/PermissionIpcService.ts`、`src/bridge/handlers/PermissionHandler.ts` 和 `webview/src/hooks/useDialogManagement.ts`。保持请求身份、对话框令牌、答案草稿、绝对截止时间及关闭确认。
- [x] 只在所属页重载后恢复仍有效的请求。已过期、已完成、无法证明归属的请求拒绝执行。宿主进程重启后不自动重交旧决定。
- [x] 将以下矩阵转为可重复的测试。保留 `DialogDraftRecovery.test.tsx`、`permissionCallbacks.test.ts`、`useMessageQueue.test.ts` 和 `scripts/bridge-streaming-invariant.test.mjs` 的既有用例。

## 验收与回退

| 操作 | 预期 |
| --- | --- |
| 双页同文不同图，交换结束顺序 | 两条记录、附件、标题、费用分别归属正确 |
| P 等审批，Q 新建并停止 | Q 停止，P 的审批有效且只处理一次 |
| P 重载两次，旧页面确认后新页面再确认 | 旧决定无效，新决定最多生效一次，倒计时不重置 |
| 关闭 P 后收到其正文、标题、异常 | Q 不显示旧内容，P 的待办资源最终释放 |
| 同一会话 ID 更换渠道或工作区 | 旧回调不进入新绑定，输入和历史不串页 |
| 单纯隐藏再显示或宿主重启 | 隐藏页可恢复，重启后无法关联的任务不自动重发 |

- [x] 跑 A 的全套检查及新增路由测试，记录匿名事件顺序。
- [ ] 项目负责人使用最终 VSIX 在真实 VS Code 复测主侧栏、辅助侧栏和编辑器页。只记录匿名编号、操作与结果。
- [x] 交付给 C 的材料应包含页面握手顺序、请求归属接口、能力列表、回放夹具及尚未替换的旧回调清单。

若出现串页、失效决定生效或重复发送，立即停止后续接入。释放集成包的任务，回到 A 的已验证包，保留 A 的数据保护。不要在同一轮切换路由。

## 执行记录

在 `feature/0.2.1` 直接提交。开工时工作区干净，HEAD 和本地远端跟踪引用都在 A 的验收点 `c19d68a`。代码截止 `500de72`，下列四个单元分别带测试。界面、十个运行时、锁文件和正式版本 0.2.0 保留。没有导入上游快照、推送或发布。

### 生产入口、失败复现与审查

| 单元 | 原问题与规则归属 | 撤回修复会失败的回归及不变项 |
| --- | --- | --- |
| B1 · `7559780` | 焦点曾兼任请求目标。由 [ChatSessions](../../../src/bridge/services/ChatSessions.ts) 按宿主分配的面板 ID、代次及工作区持有绑定，发送时保存参数。页面缓存归属见 [pageState](../../../webview/src/contexts/pageState.ts)。 | [同文不同附件、逆序完成](../../session-routing.test.mjs)和 [页面状态](../../../webview/src/contexts/pageState.test.tsx)。关闭、新建、隐藏一页不清除邻页的模型、草稿、附件和队列，无法证明归属的回调直接丢弃。 |
| B2 · `b33b36c` | 旧回调和重复 ready 会越过重载边界。由 [PageChannel](../../../src/bridge/services/PageChannel.ts) 分开页面生命周期和会话切换，宿主只向发起页代理回执。 | [页面和面板入口](../../page-protocol.test.mjs)及 [页面状态发送](../../../webview/src/hooks/usePageStatus.test.ts)。老页面的异步结果不更新新页，未知消息、超时可恢复，多参数顺序、空值、换行、冒号与中文保持原样。 |
| B3 · `f112626` | 全局运行时、过早结束及无确认重试会打断邻页。由 [chatRequest](../../../src/bridge/services/chatRequest.ts) 校验动作，[DaemonPool](../../../src/bridge/services/DaemonPool.ts) 分离进程，[UsageStatisticsService](../../../src/bridge/services/UsageStatisticsService.ts) 按工作区、渠道、请求更新同一笔用量。 | [轮次生命周期](../../turn-lifecycle.test.mjs)、[切换归属](../../transition-ownership.test.mjs)、[进程](../../daemon-pool.test.mjs)、[用量修订](../../turn-usage.test.mjs)及 [发送队列](../../../webview/src/hooks/useMessageQueue.test.ts)。切换被拒时保留原会话，未获确认的内容可编辑，重复终态不能停止下一轮。 |
| B4 · `500de72` | [PermissionIpcService](../../../src/bridge/services/PermissionIpcService.ts) 核对宿主私有目录、请求、活跃绑定、页面、令牌和绝对期限，独占写入答复，精确关闭并等确认。前端只保留答案草稿。 | [审批与重载](../../dialog-routing.test.mjs)、[原有撤销和改名证据](../../reload-evidence.test.mjs)及 [对话框交付](../../../webview/src/components/DialogDelivery.test.tsx)。旧决定不改变文件、计划模式或其他弹窗，重启不重交。 |

B4 集成复测又发现快速首帧消失、工具前后文重复、等待审批时触发停滞停止、纯文本结果清零用量、重载间隙丢标题。通过 [App 真实回调](../../../webview/src/App.sessions.test.tsx)、[流式回调](../../../webview/src/hooks/useWindowCallbacks.test.ts)、[审批队列](../../../webview/src/hooks/useDialogManagement.queue.test.ts)和上述宿主用例先复现再修复。明确回报 0 时仍覆盖旧数值，迟到的原生 ID 仅补归属。生成标题优先于首问，手动改名优先于生成标题。

### 验收矩阵的自动化证据

| 场景 | 可复跑证据 | 覆盖边界 |
| --- | --- | --- |
| 同文不同图、逆序完成 | `session-routing.test.mjs`、`turn-usage.test.mjs`、`pageState.test.tsx` | 合成附件和进程输出，断言发包内容、模型、标题、历史键、按轮计费以及邻页收件 |
| P 待批，Q 新建并停止 | `session-dialog-integration.test.mjs`、`ai-bridge/daemon.test.mjs` | 真实分发和临时 IPC 文件，即使 Q 声称要停 P，实际只向 Q 发取消 |
| 两次重载，新旧页面交错答复 | `dialog-routing.test.mjs`、`DialogDraftRecovery.test.tsx`、`permissionCallbacks.test.ts` | 受控时间、真实审批服务和前端回调，覆盖三类弹窗、到期、重放、关闭确认、草稿及焦点快捷键 |
| 关闭后正文、标题、异常迟到 | `session-dialog-integration.test.mjs`、`daemon-pool.test.mjs` | 源请求和待办释放，替换进程和邻页不受影响 |
| 相同原生 ID 跨渠道和工作区 | `transition-ownership.test.mjs`、`session-routing.test.mjs`、`App.sessions.test.tsx` | 合成日志、工作区碰撞和真实 React 状态，拒绝错误切换，旧会话不能恢复写入权 |
| 隐藏、重现、宿主重启 | `page-protocol.test.mjs`、`turn-lifecycle.test.mjs`、`dialog-routing.test.mjs` | 模拟可见性和页面重载，重建真实审批服务。新宿主不会认领旧目录或自动重发 |

匿名联测事件顺序取自 `session-dialog-integration.test.mjs` 的断言。P、Q 是面板代号，数字为页面代次。只保留事件，不保存正文、附件、令牌和凭据。

```text
P1 → claude.sendWithAttachments → showPermissionDialog
Q1 → create_new_session → codex.send → abort(Q) → done(Q)
Q1 → permission_decision(P) → 拒绝
P2 → ready → showPermissionDialog → P1 答复无效
P3 → ready → showPermissionDialog → P2 答复无效
P3 → permission_decision → 一份答复 → forceClosePermissionDialog
P3 → session_id → content_delta → done → stream_end × 1 → title_generated
Q1 → 此后无 P 的回调
```

### 协议和后续接入边界

1. [页面入口](../../../src/bridge/pageBootstrap.ts) 保存递增的 `epoch`，发送 `page_open`。宿主下发 `binding_changed` 和 `revision`。React 注册回调后仅发一次 `frontend_ready`，再放行等待消息和 12 项初始设置查询。宿主按所属页恢复流、标题、待答问题和未确认关闭。运行时 `ready` 独立触发 `onSdkLoaded`。
2. `sendToJava` 只在首个冒号拆分。需要确认的 `__ccguiRequest` 使用文档内递增的 `requestId`，收到 `bridge_result` 后结算，30 秒超时或页面卸载时释放。业务写入仍看各自回执，包含 `undo_file_result`、`undo_all_file_result`、`delete_history_session_result`、`delete_history_sessions_result`、`provider_write_result`。同一绑定重载能使用已验证的撤销凭据，过期代理不能继续操作。删除超时只重新查询。
3. `ChatSessions.track/request/claim/finish` 将宿主请求与绑定关联，焦点只供新命令选页。同一工作区、渠道、原生会话只有一个写者。`turn_changed` 标明可停止的请求。等待上下文可撤销，发送后等待 daemon 的 `accepted`，20 秒未确认中断。运行中允许同序号有效修订。停止按 `abort.targetRequestIds` 处理，5 秒未结束仅释放所属进程。`done` 唯一收尾。历史切换校验通过后才替换绑定，25 秒超时保留原会话。进程管理使用 `getBridgeProcessPids` 和所属进程校验。
4. [usePageStatus](../../../webview/src/hooks/usePageStatus.ts) 发送 `sync_loading_state` 和 `sync_completion_title`，驱动所属页状态和标题。[useWindowCallbacks](../../../webview/src/hooks/useWindowCallbacks.ts) 在应用历史后依次通过布局和普通 effect 发 `history_dom_committed`、`history_render_complete`。[WindowEventHandler](../../../src/bridge/handlers/WindowEventHandler.ts) 交给 [pageStatus](../../../src/bridge/services/pageStatus.ts) 按会话核对并记录顺序。VS Code 无 JCEF 重绘消费者，没有增加历史分页或跳转。
5. 十个渠道保留发送入口。历史读取按 [cliTools](../../../src/cli/cliTools.ts) 仅开放 Claude、Codex、Grok、OMP、DSH、ZCode、MiniMax。Kimi、OpenCode、PI 不借用其他历史。运行时重置、预连接和上下文用量按现有协议限 Claude、Grok、ZCode。文件回溯限 Claude。保留运行时不代表完成十渠道账号联调。
6. 尚未替换的旧回调以 `pageBootstrap.ts` 的 `TYPE_TO_FN` 和 `__ccg_cb_` 为准，包括流式、历史、设置、MCP、统计和 A 回执。结构化 `callback(name, args)` 只走 `callbackNames` 允许名单。旧分派命中即返回，移除动态脚本执行。回放夹具见 [同模块宿主](../../test/bridge-fixture.mjs)、[离线渠道](../../test/session-profile.mjs)及 [真实 daemon 合成测试](../../session-profile.test.mjs)。以上是接口记录，未开始 C。

### 检查、验包与剩余风险

- **完整检查**。在 macOS 的隔离源码副本上使用 Node 24.22.0、npm 11.19.1，根目录、`ai-bridge`、`webview` 各执行 `npm ci`。以清空继承凭据的环境运行 `npm run package:sessions`，其中 `npm run check` 的宿主类型、宿主与脚本 544 项、桥接 748 项、前端 160 个文件 1,353 项、前端测试和生产类型、宿主和前端构建均通过。共 2,645 项通过、0 失败。默认检查清理环境变量，跳过 1 项依赖外部 Claude SDK 的图片集成测试。
- **补测**。在独立临时目录安装 `@anthropic-ai/claude-agent-sdk@0.3.182`，项目不增加依赖。仅在隔离副本设置 `CLAUDE_IMAGE_TEST_SDK_PATH` 指向该目录的 `sdk.mjs`，单跑图片测试后再跑 `npm run test:bridge`。真实 SDK 对接本机回环模拟 API 和合成文件，四个尺寸分别测上传和文件引用。桥接复跑 757 项通过、0 失败、0 跳过，含以上集成测试及其 8 个子测试。按完整桥接结果替换默认桥接计数，合计 2,654 项。未验证在线服务。
- **模拟范围**。使用真实 `CcGuiPanel`、`BridgeServer`、Handler、React 组件与回调入口。VS Code API、可控回包、计时、外部 SDK 或 CLI 按场景模拟。另以真实 daemon 和临时文件交叉验证。所有文件实验使用合成数据和独立目录。未访问日常配置和历史来验证结果。
- **安装验证**。用 `npm run try:sessions -- --install-only` 完成无界面新装。另在同一个临时用户目录和扩展目录用 VS Code CLI `--install-extension ... --force` 顺序安装 A、B、A，每次按字节哈希核对安装后的 `dist/extension.js` 与对应包一致，哈希前缀依次为 `7ec97b7f6552`、`a7fdcf5bf1bc`、`7ec97b7f6552`。独立解包校验 217 项、前端资源、宿主语法、sql.js WASM 查询、daemon 启动和心跳通过。
- **界面观察与待验**。早期 B4 预览包曾在隔离 VS Code 窗口打开三个页面，使用合成 Claude 和 Codex。观察到主侧栏待批时编辑器停止未关闭该审批，允许一次后返回结果，辅助侧栏 Codex 可回复。也观察到快速 Claude 回复消失。已在生产回调顺序下复现并修复，最终包的实际显示仍由人工核对。按负责人要求停止界面操作。未对最终包进行界面自动化，真实账号、十个运行时的端到端交互、Windows、Linux 和远端 CI 待验。
- **审查结果**。逐单元审查并修复过期进程、焦点回退、旧回执、标题优先级、审批超时和用量覆盖等问题。`git diff --check` 通过。保留原有用例、类型检查、检查范围和依赖版本。`bridge.ts` 从 2,128 行降至 1,860 行，仍保留原有标签分发。`HistoryService.ts` 与 `streamingCallbacks.ts` 仍较大，本轮限定在归属校验与流式顺序。Node 模块类型、VS Code CLI 弃用提示、VSCE 文件数量和 Vite 大分块提示仍在。
- **运行代价与数据边界**。旧渠道含进程级状态，因此每个活跃绑定按需启动独立 daemon。并行页会增加内存，长会话的页面快照、在途回放和逐轮用量数据可能增长。无法确认工作区的旧历史不自动续接，缺少工作区的旧费用行保留但不计入项目汇总。重启宿主不自动恢复旧权限决定。真实工具调用已产生的外部效果不会因停止而撤销。

### 本地安装包与回退

| 文件 | 字节 | SHA-256 |
| --- | ---: | --- |
| `ccgui-phase-b.vsix` | 4,123,647 | `9953405bc7341d337efac628c87a71bbba276c6226512df256edd91ec0d8b4d4` |
| `ccgui-repair.vsix` | 4,118,492 | `92a71c4e0dc5c815e017269e73b8338e0161437f4822ac742f16448b1123c497` |
| `vscode-cc-gui-0.2.0.vsix` | 4,101,165 | `b38076d2444dcb4bd0c7fa8dbe735b6a498db91d30c18019bbb7b293707ac6c4` |

包保存在仓库根目录，遵循现有忽略规则，不提交二进制。A 包和原始包的 SHA-256 与开工前相同。人工验收运行 `npm run try:sessions`，详见[分步指南](../verify-sessions.md)。回退前先停止正在运行的任务并关闭测试窗口。只使用隔离配置时可直接运行 `npm run try:repair` 对照 A。若曾覆盖安装，请在相同配置重装 `ccgui-repair.vsix` 并重载窗口。回退不撤销用户文件或业务数据的已提交更改。等待项目负责人确认，停在 B。
