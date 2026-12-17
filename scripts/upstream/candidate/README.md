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

## C 的实际导入与复核

`25c7d523a8d7352ca5e73f0e1436929015a6a1f7` 只导入上游两棵原树，共 1,618 个文件。取材前核对标签和 commit，导出到空临时目录并核对大小写冲突、路径、模式与内容。上游许可见仓库根 `LICENSE-jetbrains.txt`。另从同一提交补齐上游测试相对引用的 `docs/opencode/samples/opencode-1.18.32`，该夹具无运行时入口。

| 目录 | 上游原始 tree | C 适配 tree |
| --- | --- | --- |
| webview | `939b3e88aea2b30c09d246f3ed7a68875e020646` | `fe9a0d7c5730c04ccc7ecda4312ee2a50972f3f1` |
| ai-bridge | `2c7dda56f4c87becf52df31cbffcbbe2977f83db` | `eda2b85173d116435e98e6e37f40cadd592cd46d` |

C 结束时按 8 组登记全部 52 个路径、测试及退出条件。相对原树，前端 48 个文件，桥接 4 个文件，共增加 427 行、移除 147 行。宿主、VS 构建、启动、输入和队列辅助逻辑及回归由 `src/`、`vscode-webview/` 和 `scripts/` 独立维护。

## D 的补丁复核

沿用 C 的导入点与固定上游，未变更依赖和锁文件。[patches.json](patches.json) 的 13 组覆盖 76 个不同路径，包含前端 68、桥接 8，相对原始导入增加 980 行、移除 209 行。C 已登记的跨阶段文件仍各归一组，同时补列 D 的回归。D 修改了 17 个原登记文件，新增 24 条路径。每组都记录了适配何时可以移除。

| 目录 | D 适配 tree | 主要边界 |
| --- | --- | --- |
| webview | `20cfbbee8dcae752754bdf3f92080e79f3d88124` | 页面回执、交互身份、原生能力与历史展示。VS 专用订阅和回归保留在共享目录外 |
| ai-bridge | `636ab7767c53051c44fcf22ef2a6317e91138f8b` | 探测 CLI 的参数和版本、当前 CLI 账号只读额度。沿用原有 app-server 线程、问答和历史实现 |

宿主按 [24 项消息记录](../v0.7-events.md#d-预览协议实测范围)复核新上游。优先重验失去页面归属、跨线程、拒绝权限、配置冲突和空中间页。候选尚待人工验收，`source.json` 的原始上游标识、验收和发布字段保持不动。

## E 的补丁复核

以 `4ac60ee` 为起点，保持上游 `2a88d5f6e9331f6fe909f63edede17113db4cda3` 与原始导入 `25c7d52`。E 修改共享前端 34 个文件，15 个已登记，另增 19 个路径。当前 16 组共 95 个路径，前端 87、桥接 8，相对原始导入增加 1,618 行、移除 314 行。清单逐路径检查、二进制补丁回放和最终 blob 对比通过。未修改依赖、锁文件或 `source.json` 的来源、验收和发布字段。

| 目录 | E 适配 tree | 后续跟版重点 |
| --- | --- | --- |
| webview | `99326f4fb2000013efeaaebf73276a39f0d9bdd7` | 历史回执和目录、恢复提示、同仓只读、草稿和图片所有权、评审交接、显示与通知偏好 |
| ai-bridge | `636ab7767c53051c44fcf22ef2a6317e91138f8b` | 与 D 相同。保留原生事件转换，VS 分页、目录与标题决策在宿主，不改 CLI 日志 |

复核 [E 消息映射](../v0.7-events.md#e-预览协议实测范围) 时同时跑 `scripts/*-e.test.mjs`、`vscode-webview` 回归和 [长对话模拟](../phases/05-history-chat.md#执行记录)。VS 特有的路由、状态、启动器和测试不写进两棵共享树的路径统计。

**依赖复核**　根依赖未升级。共享目录使用原快照锁文件。React/React DOM 的声明由 ^19.2.0 变为 ^19.3.0。新增开发依赖 es-module-lexer 和 Playwright，前者用于解析分块引用，后者仅保留上游测试。移除旧 singlefile、Tailwind Vite 插件、clsx、motion、react-day-picker、tailwind-merge。桥接新增 smol-toml 1.9.0 与 yaml 2.9.1，保留 sql.js 与实际 WASM。VS 构建只产出 VS Webview 所需资源，跳过 JetBrains 原生 Markdown 独立窗口及 Java 资源复制。

1. 同步前按 [sync.md](../sync.md) 运行两组审计，核查 Java、资源与测试的语义变化。对比 `git diff --name-status -M`，确认重命名和删除。
2. 执行 `node scripts/upstream/candidate/check-patches.mjs`。脚本核对已提交 tree 与逐路径清单，从干净原树导出，用实际二进制 diff 做 `git apply --check` 和回放，逐个比对目标 blob。未提交差异仍需另查 `git diff` 和暂存区。
3. 下一版把 `git diff --binary 25c7d52 HEAD -- webview ai-bridge` 输出到临时文件。仅在新提交的临时导出中试用，按组重验并移除上游已覆盖的改动。分开提交新原树及 VS 适配，复核后更新来源、tree、补丁与退出条件。冲突或未登记者须重新审查。
4. 跑回退基线、完整检查、VSIX 验证与双版本人工矩阵。候选、已验收与已发布分别记录。当前还没有 v0.7 完整签收点。

## F 的补丁复核

工作基础为 `ee3ce9c`，保留 `3307eca` 之后已有的模型后缀修复。固定来源与原始导入点不变。F 相对开工时改动上游目录 32 个路径，复用原登记 14 个，新增 18 个。当前 [清单](patches.json) 共 22 组，113 个不同路径，其中 Webview 94、桥接 19。相对原始导入增加 2,131 行、移除 423 行。无依赖升级或锁文件变化。

| 目录 | F 候选 tree |
| --- | --- |
| webview | `19d3d33aed4f9ed581f1166f4d382141d643a71b` |
| ai-bridge | `7e5f3951a0a58370cb9d74e54a396bdec7b4689f` |

`node scripts/upstream/candidate/check-patches.mjs` 已从原始树回放补丁并逐文件核对。下一版优先复核常驻进程的轮次和审批、DSH 共享主机、agy 权限失败行为、原生步骤解码及 Webview 回执。按清单内的测试和退出条件删掉上游已覆盖的分支。历史文件、用户配置及安装来源的最终判定留在 VS 宿主。人工验收和发布字段保持空值。

## G 补丁复核

从 `955d58d` 到 `9c147a1`，共享目录改动 27 个路径，原清单覆盖 5 个，新增 22 个。[当前清单](patches.json) 共 26 组 135 个路径，Webview 110、桥接 25。相对原始导入增加 2,789 行、移除 505 行。原始来源、样本及验收发布字段不变。宿主把锁中已有的 jsonc-parser 3.3.1 声明为直接依赖，用于保留声明外的注释和格式。

| 树 | G 的 Git tree | 下次跟版复查项 |
| --- | --- | --- |
| webview | `8cd3443c23c2e7c9c34493ea2de9a00777f85c94` | 供应商菜单与选择回执、原生选取文件、Hooks 声明编辑、报表 Worker 及本地图片复制 |
| ai-bridge | `24937dfd79e5b427bf76265579594f41a045eecf` | 请求级配置、凭据隔离、原生版本指纹和持久进程复用 |

从 `25c7d52` 导出后应用二进制差异，`node scripts/upstream/candidate/check-patches.mjs` 检查两个树、样本和 135 个文件的对象摘要通过。VS 的扫描器、固定价格和 TokenTracker 许可位于共享树外的 [runtime/usage](../../../runtime/usage/)，跟版时另对照固定提交的 usage Java 与资源目录，按 [G 六源对账](../phases/07-settings-usage.md#六源统计验收) 核验。仅在上游具备相同约束且回归通过后删除对应补丁。

## G+ 的补丁复核

固定来源、导入点、样本和 ai-bridge 均未改变。以 `107cd8c` 为起点，当前前端树 `c2ee4d6f60852d16fd95d6943645dea4a87d250a`，桥接树 `24937dfd79e5b427bf76265579594f41a045eecf`。已用 `node scripts/upstream/candidate/check-patches.mjs` 从 `25c7d52` 应用二进制补丁并核对 30 组共 151 条路径，webview 126、ai-bridge 25。

- 退掉临时铃铛页、偏好组件及 ChatHeader 差异。上游 ChatHeader 原样恢复。通知、消息缩放和当前 CLI 检查分别转入行为与依赖页，保留 F 的更新状态与 G 的统计生命周期。
- [补丁清单](patches.json) 增加视图入口、分组导航、基础配置、CLI 和模型选择范围、外层 TSX 的 React 类型解析。备份区只复用原有动作，供应商设置从同一页进入。原补丁的撤回条件仍按功能核对。
- VS 独有的路由、需要原生确认的配置编辑、SDK 事务和模拟页面测试位于共享树外。重放时另检查 [G+ 技术记录](../phases/07b-settings-center.md) 和 [协议](../v0.7-events.md#设置中心-g-补充协议)。应用上游差异后不得自动覆盖 VS 数据。

### G+ 设置页截图复核

[截图复核](../phases/07b-settings-center.md#g-设置页截图复核)沿用同一上游和导入点。补丁清单更新为 31 组、165 条路径，含 Webview 140 条、ai-bridge 25 条。前端树为 `52a463ba498197dd616f49f80c2f43ec06fcd1a1`，桥接树未变。下次同步同时核对 VS Code 的 SettingsCenter、NotificationChoices、ManagedSdk 和 AdvancedSettings，确认共享组件在实际页面挂载，保留 SDK 检测失败与离线状态的回归测试。
