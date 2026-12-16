# 首次导入前的本地行为清单

[source.json](source.json) 锁定候选，保留后续发现的 HEAD。日期取提交时间。上游、历史基准、B 的工作树均不参与比较。[reports.json](reports.json) 保留四轮完整输出的摘要、路径指纹、事件统计及 SHA-256。用 [sync.md](../sync.md) 的两条命令分别代入 refs 中三个 SHA 即可重建原始 JSON。全区间另核对了 git diff -M 的 2,207 个路径及 350 条 Java 路径。B 比旧基准多四个同名声明。短区间仍为新增 13、移除 4、Java 84。

[paths.json](paths.json) 将 0.5.6 至 v0.7 对 B 的差异逐路径登记。前端 localOnly 257、diverged 407，桥接 39、66。两组也包括 VS 从未移入或任一方已经删除的文件。下表按主要责任分类，跨组文件同时受相关约束。C 表示本阶段的目标，实际证据以[执行记录](../phases/03-claude-preview.md)为准。B 专用回归在固定提交的临时副本中继续运行，当前仓库另保留宿主、脚本及迁出的 VS 测试。

| 组 | B 行为及保留决定 | 新所有者与阶段 | 回归依据 |
| --- | --- | --- | --- |
| 页面与品牌 | 保留 VS 语言、主题、版本、变更记录和资源协议。舍弃 Gradle、JCEF 及 Java 拷贝 | C 的 panel、pageBootstrap、vscode-webview、根构建 | page-protocol、vsix、C 资源测试 |
| 引用与上下文 | 保留活动文件、编辑器行号、资源管理器 URI、文件名解析及终端去重 | C 的 FileHandler、RuntimeContextService、vscode-webview/dropPathUtils，图片扩展在 E | dropPathUtils、runtimeContext、C 实际发送 |
| 输入 | 保留中文合成、图片、引用、历史输入与快捷键语义。提示增强和节点管理未授权 | C 复用 ChatInputBox，增强与配置在 G | useSubmitHandler、usePasteAndDrop、B 的 useCompositionSafeTagRendering |
| 模型与渠道 | 保留按页选择、长上下文与 Claude 模型；CLI 专属目录关闭 | C 的 ChatSessions 和 useModelProviderState，D、F 恢复其余目录 | session-routing、useModelProviderState、resolveProviderModels |
| 发送与队列 | 保留未确认输入、分页面草稿与附件，重载不重交，不以文本去重 | C 的 PageChannel、useMessageSender、useMessageQueue，E 扩展编辑排序 | turn-lifecycle、page-protocol、useMessageQueue、B 的 pageState |
| 流及标题 | 保留快照修订、流式分块、同文不同图、手动标题优先，旧单参快照退出 | C 的 ClaudeStream、ClaudeSteer、windowCallbacks | bridge-streaming-invariant、turn-usage、streamingCallbacks、steer-service |
| 聊天呈现 | 保留思考、工具、compact 和子代理展示，旧 JCEF 重绘不移植 | C 复用上游 App、MessageItem 和工具块，E 扩展交互、长历史 | App.sessions（B）、MessageItem、groupBlocks、page-protocol |
| 授权与待办 | 保留请求归属、问题答案草稿、绝对期限、关闭确认和重载 | C 的 PermissionIpcService、dialogProtocol、上游弹窗与 VS 入口 | dialog-routing、session-dialog-integration、DialogDraftRecovery |
| 常驻与回收 | 保留懒启动、按轮取消和迟到退出保护。替换旧多渠道 daemon | C 的 DaemonPool、ClaudeRuntime 和上游 daemon | daemon-pool、daemon.cancellation、runtime-lifecycle、项目信任测试 |
| 历史读写 | 保留工作区、原生 ID、渠道核实及标题；删除按钮和宿主删除关闭 | C 的 HistoryService 与 HistoryAnnotations，E 接分页后再审删除回执 | transition-ownership、reload-evidence、historyEntrypoint、B 的 useSessionManagement |
| 变更凭据 | 保留 A 的脏编辑、路径、版本与回收保护，预览禁写 | C 保留 FileUndoService，E 重接面板逐项结果 | fileUndo、reload-evidence、B 的 StatusPanel |
| 设置与供应商 | 保留 A 的原子写、回滚、未知字段及凭据隔离，除已核对的会话偏好外禁止修改 | C 保留 ProviderStore、CodexSettingsStore 及门禁；G 再接供应商、MCP、技能和提示 | config-transaction、bridge-privacy、ProviderStore、B 的 useProviderManagement |
| Codex | 保留 B 可回退 SDK、线程取消、补丁解析与审批。C 不启动 | D 才启用原生 CLI、目录与历史 | B 的 session-profile、codex-patch-parser、codex-mcp-admin |
| 其他运行时 | 保留 B 的八渠道、DSH 两代审批、预设、主机与登录逻辑。C 不启动 | F 逐渠道重验，E 先提供历史边界 | B 的 dialog-routing、runtime-provider、preset-overlay、opencode-channel |
| 统计 | B 的 TokenTracker 聚合与安装不改动，预览无入口 | G 采用本地统计；C 仅保留单轮用量 | turn-usage、B 的统计及前端全套 |
| 宠物 | B 只有部分状态接口。IDEA 桌面与市场不移植 | 平台豁免，H 复核 | B 的 petState、预览拒绝未知操作 |

回退时使用同一基线的完整包。禁止把 B 单个脚本复制进 C 运行时。原始提交的两棵树由 Git 对象和文件模式共同校验，后续只允许清单内补丁。
