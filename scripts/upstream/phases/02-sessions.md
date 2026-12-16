# 02 · B 隔离会话，统一消息收发

讨论稿 · 未实施 · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**验收目标**。继续用 A 的旧界面，让侧栏和编辑器页同时工作。用户切焦点、新建、停止、关闭或重载一页时，另一页的文字、附件、模型、队列和审批始终保持正确。

依赖 [A 的检查与数据保护](01-baseline.md)。保留 A 的可安装包，从已验证的 A 提交开始集成开发。本阶段不导入上游快照、不替换渠道运行时、不实现历史分页。A 的删除、撤销与配置回执也要经过新路由。

## 先建立一份可复现的失败样例

用两个假的 Webview 和可手动控制顺序的进程输出调用真实分发入口。P 页用 Claude，Q 页用 Codex，发送同一段文字，附件不同。挂起 P 的审批，切到 Q，创建新会话，再投递 P 的标题、正文和结束回调。核对每个窗口收到的消息与内部待办列表。测试文件建议放在 `src/__tests__/`，用假的 transport 注入事件，避免在测试中复制业务判断。

## 建议提交

### B1 · `refactor: track chat ownership per webview and session`

- [ ] 从 `src/panel.ts` 的绑定、激活、销毁入口追踪到 `src/bridge.ts` 的 `registerWebview`、`unregisterWebview` 和 `_resolveWebview`。把面板身份和当前焦点分开，由宿主生成稳定标识。隐藏不等于关闭。
- [ ] 把工作区、运行渠道、所选模型、当前会话与代次按面板保存。每次发送冻结本轮参数，将 requestId 关联到绑定。页面提供的标识不能决定跨页路由。
- [ ] `_handleCreateNewSession` 只清理本页旧绑定，不能全局 clear。发往已关闭会话的消息不可兜底发给激活页。主题等明确的全局事件允许广播。

通过条件是给 P 新建会话不会清掉 Q 的请求、标题或用量。命令面板仍把新操作发给用户当前选中的目标页。

### B2 · `feat: handle page readiness and typed callback delivery`

- [ ] 在 `src/bridge/MessageDispatcher.ts`、`src/bridge/handlers/WindowEventHandler.ts`、`src/bridge/handlers/helpers.ts` 和页面入口定义受支持的请求、参数、成功/拒绝及超时行为。保留现有字符串入口，确保内容中的冒号、换行、Unicode 不被截断。
- [ ] 新通道按允许的函数名和参数数组分发，能传 0、1 或多个参数。旧页面只走原兼容路径，同一事件不得同时投两套回调。未知请求要明确失败并能恢复输入状态。
- [ ] 区分页面 ready 与运行时 ready。支持 `sync_loading_state`、`sync_completion_title`，记录 `history_dom_committed`、`history_render_complete` 的实际消费者。仅用于 JCEF 重绘的部分应注明豁免。

通过条件是同一页面重复 ready 不导致重复发送，旧页面迟到的回执不修改新页面，多参数顺序和空值保持一致。

### B3 · `fix: reject stale stream events and route cancellation to the owning turn`

- [ ] 对照 `src/bridge.ts` 的 `_sendToBridge`、`_handleDaemonLine`、`SessionHandler.ts` 及 `webview/src/hooks/windowCallbacks/`。约束发送、接受、输出、停止、终态及重试的状态转换。
- [ ] 区分切换会话与停止一轮。接受切换后旧回调失效，拒绝切换保留原会话。旧结束事件无法结束下一轮。允许本轮有效的同序号修订。
- [ ] 保留旧 daemon 按请求取消。给 C 留出进程控制接口，支持中断等待上下文的发送。未确认接收的消息保持可编辑，不因 ready 或模型刷新重复发送。

### B4 · `fix: replay pending dialogs only for the active binding`

- [ ] 核对 `src/bridge/services/PermissionIpcService.ts`、`src/bridge/handlers/PermissionHandler.ts` 和 `webview/src/hooks/useDialogManagement.ts`。保持请求身份、对话框令牌、答案草稿、绝对截止时间及关闭确认。
- [ ] 只在所属页重载后恢复仍有效的请求。已过期、已完成、无法证明归属的请求拒绝执行。宿主进程重启后不自动重交旧决定。
- [ ] 将以下矩阵转为可重复的测试。保留 `DialogDraftRecovery.test.tsx`、`permissionCallbacks.test.ts`、`useMessageQueue.test.ts` 和 `scripts/bridge-streaming-invariant.test.mjs` 的既有用例。

## 验收与回退

| 操作 | 预期 |
| --- | --- |
| 双页同文不同图，交换结束顺序 | 两条记录、附件、标题、费用分别归属正确 |
| P 等审批，Q 新建并停止 | Q 停止，P 的审批有效且只处理一次 |
| P 重载两次，旧页面确认后新页面再确认 | 旧决定无效，新决定最多生效一次，倒计时不重置 |
| 关闭 P 后收到其正文、标题、异常 | Q 不显示旧内容，P 的待办资源最终释放 |
| 同一会话 ID 更换渠道或工作区 | 旧回调不进入新绑定，输入和历史不串页 |
| 单纯隐藏再显示或宿主重启 | 隐藏页可恢复，重启后无法关联的任务不自动重发 |

- [ ] 跑 A 的全套检查及新增路由测试，在真实 VS Code 验证主侧栏、次侧栏和编辑器页。记录回调顺序与匿名绑定标识，禁止留存正文、凭据或附件。
- [ ] 交付给 C 的材料应包含页面握手顺序、请求归属接口、能力列表、回放夹具及尚未替换的旧回调清单。

若出现串页、失效决定生效或重复发送，立即停止后续接入。释放集成包的任务，回到 A 的已验证包，保留 A 的数据保护。不要在同一轮切换路由。

**执行记录**　起止 SHA ___ ｜ B1–B4 提交 ___ ｜ 测试和双页录像或日志 ___ ｜ 待处理项 ___
