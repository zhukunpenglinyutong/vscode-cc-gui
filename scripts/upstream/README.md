# 从 VS Code 0.2.0 追到 JetBrains v0.7

2026-12-17 · 基于两个本地 Git 仓库的迁移决策稿 · [消息差异清单](v0.7-events.md) · [后续跟版和审计命令](sync.md)

**当前 VS Code 0.7.0 预览版跟进 JetBrains v0.7。** 参见[本次差异与验证](v0.7-review.md)。后续在项目里调用 [`$ccgui-sync`](../../.agents/skills/ccgui-sync/SKILL.md)，按[手动跟版流程](sync.md#手动跟版)处理正式 Release。适配基于已导入的原树，累计验收从上次签收点复查。

完成旧版修复和会话隔离后，首次新版预览验收放在真实 VS Code 里。让侧栏与编辑器页各发一条 Claude 消息，在一边审批或停止，另一边继续输出。随后重载其中一页，回答、附件、队列和待审批状态仍各归原主。通过后按同一套归属规则接 Codex。这个实验能同时检验前端能否直接复用、宿主拆分是否足够、旧能力是否能保住。

## 执行文档

**H 阶段使用当时的 0.2.1 候选包。** 该阶段完成 macOS 和 Linux 容器的最低版与稳定版检查。Windows、远程宿主与部分交互尚待验收。未发布，未推进上游验收点。

先看 [H 验收记录、制品与回退](verify-release.md)、[协议去向](contracts.md)、[跟版步骤](sync.md#h-只读跟版)。本地隔离试用执行 `npm run try:center`，参见 [19 步离线自测](verify-settings-center.md)。安装器只选与当前清单版本一致的包。此前 [G+ 设置中心](phases/07b-settings-center.md) 仍保留当时的预览证据。

此前阶段见 [G 技术方案与验证](phases/07-settings-usage.md#执行记录)、[G 离线自测与回退](verify-settings-usage.md)、[G 的 14 项协议](v0.7-events.md#g-预览协议实测范围)。 F 保留 Claude 与 Codex，恢复八个 CLI 渠道并新增 Antigravity。见 [F 执行与验证](phases/06-cli-providers.md#执行记录)、[离线人工自测与回退](verify-cli-providers.md)、[F 的十项协议](v0.7-events.md#f-预览协议实测范围)、[E 实现与实测](phases/05-history-chat.md#执行记录)、[20 步隔离自测](verify-history-chat.md)、[27 项协议及评审回执](v0.7-events.md#e-预览协议实测范围)、[D 执行记录](phases/04-codex.md#执行记录)、[离线手测及回退](verify-codex.md)、[24 项协议](v0.7-events.md#d-预览协议实测范围)、[固定来源与补丁](candidate/README.md)、[C 回退包](verify-claude-preview.md)、[B 双页验证](verify-sessions.md)和 [A 数据保护](phases/01-baseline.md#执行记录)。`lastVerified` 与 `lastPublished` 保持空值。

下文的差距、工期与初始实测保留为规划时的历史基准。当前安装和检查命令以 [跟版流程](sync.md) 与各阶段执行记录为准。

| 阶段与执行文档 | 建议提交 | 本阶段结束时要能演示的结果 |
| --- | --- | --- |
| [01 · A 检查基线与数据保护](phases/01-baseline.md) | A1–A5 | 旧界面正常工作，撤销、删除、切换配置失败都不会让用户丢数据，修复包可独立安装 |
| [02 · B 会话与协议](phases/02-sessions.md) | B1–B4 | 两页并发时，停止、审批、重载互不影响 |
| [03 · C 上游快照与 Claude 预览](phases/03-claude-preview.md) | C1–C5 | 真实 VSIX 中用新界面完成 Claude 双页对话与当前轮插入 |
| [04 · D Codex 原生 CLI](phases/04-codex.md) | D1–D6 | 不依赖旧 SDK 即可对话、审批、停止、读取原生历史并续聊 |
| [05 · E 历史和聊天体验](phases/05-history-chat.md) | E1–E7 | 在回复期间跨页查看旧提问，返回最新时没有丢失或重复消息 |
| [06 · F 其余 CLI 渠道](phases/06-cli-providers.md) | F1–F6 | 原有八个其他渠道逐一可用，新增 Antigravity |
| [07 · G 设置与统计](phases/07-settings-usage.md) | G1–G5 | 对话独立选供应商、配置可恢复、六源统计断点续扫不重复 |
| [07b · G+ 设置中心](phases/07b-settings-center.md) | G6–G12 | 上游分组导航和基础配置、全局供应商与 SDK、扩展和权限、隔离候选包 |
| [08 · H 发布验收与持续跟版](phases/08-release-sync.md) | H1–H4 | 有三平台候选、升级及回退证据，能从上次验收点复演下一次同步 |

### 怎样按阶段提交

1. 首先将本组文档和只读审计工具作为独立的准备工作保留。每次选一个编号执行，例如 A1。先看入口文件和未提交变化，再补失败用例、做最小修改、跑相关检查、只审阅本单元的差异。
2. 每个编号都给出了建议的英文提交标题。需要时可以再拆小。实现与证明相关行为的测试一起提交。不要将无关重构、生成文件或版本升级混入修复。完成时在文末记录实际 SHA、验证证据、未通过项和回退办法。阶段内记录可在下一次提交或阶段收尾时补齐。
3. A 可独立交付。B 按项目负责人要求直接在开发分支 `feature/0.2.1` 上提交。C 导入快照后，构建入口和前端测试位置以预览工程为准。每阶段都可以停下来审阅，H 再决定是否正式对外发布。
4. 使用下方估算安排讨论，实际以首轮测试结果调整。尤其是 A 的历史删除需要前后端共同改动，若现有数据不足以确认归属，优先保护数据并标出降级行为。

**后续按单元执行的示例**（需先确认对应阶段）。

> 阅读指定阶段的执行文档，只执行本次确认的单元。先记录当前失败情况，再修改并验证。完成后列出改动文件、通过与跳过的检查、剩余风险和建议提交标题。保持其他工作不变，停在本单元的验收点，暂不提交、不发布。

## 1. 版本和工作量依据

| 对象 | 本地证据 | 采用方式 |
| --- | --- | --- |
| VS Code | `feature/0.2.1` 的 `8fef3da`，清单仍为 0.2.0。标签 `refs/tags/v0.2.0` 是 `38d6337`，还有同名分支 | 从当前 HEAD 出发，保留发布后 `9c7c9ca` 的 Claude 供应商修复及文档变动 |
| 上次明确的迁移 | `6946d14` 迁移 0.5.3–0.5.4，`c2c704b` 迁移 0.5.5–0.5.6。上游标签实际为 `refs/tags/0.5.6`，提交 `5a06d2502` | 用作近似三方比较基准。两个仓库分开维护，旧迁移有取舍，不能当作完整同步点 |
| 目标 | JetBrains 的 `feature/v0.7.1`、本地 `main`、`refs/tags/v0.7` 都是 `2a88d5f6e`。Gradle 和变更记录也指向 0.7 | 以这个提交验收。分支名称不代表已具备另一个版本的功能 |

从 0.5.6 到 v0.7，上游有 **1,116 次提交，去掉合并提交为 792 次**。Git 汇总 2,207 个文件变更，其中 Webview 1,033、ai-bridge 324、生产 Java 350。仅 Java 的 provider、handler、session 三个目录就分别涉及 87、86、31 个路径。这里包括修复、测试和重构，不能用文件数换算功能完成率。

### 差距是怎样累积的

按上游 [v0.7 对应的变更记录](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/blob/2a88d5f6e9331f6fe909f63edede17113db4cda3/CHANGELOG.md) 分组，表中列的是回归测试来源。实施时直接对照目标版本。

| 阶段 | 上游影响迁移的变化 | 对 VS 的意义 |
| --- | --- | --- |
| 0.5.7–0.5.9 | Claude 按轮分页、Codex 大历史索引、流式尾部增量、队列排序、多个模型更新 | VS 0.2.0 已追过部分模型和流式修复。重点查历史与消息顺序，避免重复改模型表 |
| 0.6.0–0.6.3 | Codex 常驻原生运行时、计划和审查、原生目录、上下文分离、审批与回放 | 最大的一次架构变化。重新定义宿主如何启动、续接和停止 Codex |
| 0.6.4–0.6.6 系列 | 启动历史加载、异步提问、供应商备份与会话绑定、Hooks、OMP RPC、按 Git 远端匹配 | 会话身份、配置写入与任务所有权需一起设计 |
| 0.6.7–0.6.9 | Antigravity、Markdown 批注、Claude 配置目录、工具分组、图片、审批面板、队列和长会话优化 | UI 能复用，但新渠道、图片、配置、历史和审批要有实际宿主服务 |
| 0.7 | 六源本地统计、Claude 当前轮插入、跨页提问目录、CLI 更新及消息恢复修复 | 单独见[最近一版的增量演练](sync.md) |

工作区另有未并入当前 HEAD 的本地分支 `pr-18-818`。它的 `f7465de` 支持 OpenCode 模型名里的 Ollama 标签，例如 `ollama/qwen3.6:35b`。上游 v0.7 仍会过滤该形式。建议在渠道验收中加入此例，单独评估该修复。上述统计没有把分支上的工作当作已发布能力。

### 两个能共享的目录

比较两端全部已跟踪文件，含测试、构建配置和资源。以相同路径下的 Git 对象及文件模式判断一致。重命名会体现为一删一增。

| 目录 | VS Code | JetBrains | 相同 | 同路径不同内容或模式 | 仅 VS Code 有 | 仅 JetBrains 有 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| `webview/` | 728 | 1,230 | 159 | 427 | 142 | 644 |
| `ai-bridge/` | 217 | 388 | 60 | 127 | 30 | 201 |

再引入 0.5.6，检查两端任意一端仍存在的路径。下表中“单边变化”包括删除或从未移入。Webview 有 62 个基准路径已从两端消失，未列入。

| 目录 | 两端已一致 | 仅上游相对基准变化 | 仅 VS 相对基准变化 | 两端各异 | 三份都在且各异 | 其中试合并有冲突 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Webview | 159 | 583 | 238 | 392 | 222 | 157 |
| ai-bridge | 60 | 259 | 34 | 65 | 53 | 34 |

在临时副本对最后两列逐文件运行 `git merge-file -p VS 基准 JB`。275 个可比较的文件有 191 个文本冲突，84 个能合并。另有 182 个两端各异的路径缺一份，需判断是历史遗漏、删除还是替换。此实验只衡量文本冲突，不验证运行行为。冲突包括 `App.tsx`、`ChatHeader.tsx`、`daemon.js`、`permission-ipc.js`、Claude 会话服务等主路径。VS 独有的 142 个 Webview 文件中有 90 个属于旧 TokenTracker 看板，可以按模块处理。

### 真正的兼容边界

VS 的 27 个 Handler 声明了 213 个消息名，Java Handler 静态可识别 293 个。双方同名 186 个、JetBrains 独有 107 个、VS 独有 27 个。**107 个里有 34 个在 0.5.6 已经存在**，包括 Codex 分页和额度。另有 20 个属于宠物功能，包含在这 34 个里。后续新增 73 个，上游移除 9 个。完整分组见[清单](v0.7-events.md)。

消息名只覆盖一个方向。动态路由、页面直连、启动变量、回调参数、时序及处理结果要另查。以下四个例子直接决定迁移顺序。

| 用户操作 | 从两端代码和实验看到的差异 | 若直接替换 |
| --- | --- | --- |
| 新建、切换、发送 | 上游 `webview/src/hooks/useMessageSender.ts` 依赖宿主保存每页身份。VS 的同名文件显式传渠道、模型、会话等。[WindowEventHandler.ts](../../src/bridge/handlers/WindowEventHandler.ts) 忽略新建请求内容，[bridge.ts](../../src/bridge.ts) 的 `_handleCreateNewSession` 清空多张共享表 | 切换令牌丢失，可能把另一页的模型、会话或回执用于当前页 |
| 流式回复与重载 | VS 的 [panel.ts](../../src/panel.ts) 主映射只传一个 content，另有 `js_eval`。上游已移除 `onMessage / onTurnMessages / onSessionMessages / onSendError` 四个旧接收点，依赖 `updateMessages(json, sequence)`、多参数 `onStreamStart`、`onCodexRuntimeEvent` 等 | 页面可能可见，但流式正文、错误或重载后的历史丢失 |
| 停止、审批 | VS 一个 daemon 分发十个渠道，有按请求取消和弹窗重放。上游 `ai-bridge/daemon.js` 分离常驻与单次命令，普通请求排队，控制消息另行处理。权限关联转向 `executionScope` | 非常驻渠道可能被拒绝，停止可能指错任务，审批可能一直等不到答复 |
| 批量删历史 | 上游 `useSessionManagement.ts` 发送 `{sessionIds, provider, requestId}`。[HistoryService.ts](../../src/bridge/services/HistoryService.ts) 的 `deleteHistorySessions` 只认数组。隔离实验用假删除函数，传新版对象返回 `success:true, deleted:0, sessionIds:[]` 且丢失 requestId，传旧数组才调用一次 | 假成功或界面等待。底层通用删除还会遍历多个项目，并可能按 Codex 文件正文包含 ID 判定，须先限制作用域 |

## 2. 哪些要拿过来，哪些留在 VS Code

| 范围 | VS Code 现状及目标处理 | 第一批验收动作 |
| --- | --- | --- |
| 聊天界面 | 沿用上游 React、样式、翻译、消息归并和测试。补工具摘要、同文件编辑合并、图片预览、RTL、局部缩放、审批底栏、待处理标记、队列编辑/排序/立即发送 | 320 px 侧栏与宽标签页、暗亮主题、中文输入法、两次同文不同图、长输出、重载草稿 |
| Claude | 现有 SDK、权限、模型、历史和额度保留语义。补当前轮插入指令、后台续轮与停止、compact 摘要、手动标题、配置目录、按会话选供应商、MCP 首次等待上限 | 支持插入时确认位置，老 CLI 保持排队。刷新后正文、思考、工具和位置一致，切供应商不沿用旧配额 |
| Codex | VS 已有单轮 app-server 和 exec 回退，安装判断仍要求 SDK。迁移到常驻原生 CLI，补原生目录/模型/技能/MCP、计划与审查、同步/异步问答、审批前 Diff、子代理、配额和线程恢复 | 新旧 CLI 隔离夹具验证。建议模式改文件前确认，撤销不影响用户修改，取消后能继续同一线程 |
| 其余渠道 | 现有 10 个运行时中仅 7 个有历史入口。补 Kimi、OpenCode、Pi 历史。新增 Antigravity，内部键 `gemini`，运行 `agy`，单独验证 Auto、沙箱、提问、子代理、历史和额度 | 每个渠道列出启动、发送、停止、恢复、附件、审批、用量的支持情况。缺原生能力明确禁用，不退到 Claude |
| 其他 CLI 兼容修复 | Grok 保留 ACP 并补提问、用量。OMP 补审批模式和表单。DSH 补预设、历史、远端取消。ZCode 0.18、MiniMax 0.7.x 做回放。OpenCode 工具和思考过程跟随新版 | 同一项目两页切换、Windows 启动器与多行输入、缺 CLI/版本不符、停止后无孤儿任务 |
| 历史和性能 | 从全量读写逐步改为按轮分页、可取消的恢复、可重试游标、跨页提问目录、日期分组、标题重生成、局部更新。保留 VS 的“回到正在运行的会话” | 读旧页时继续发送，过期快照不覆盖新消息。试 1,000/10,000 轮，测首屏、增量、滚动、内存和取消 |
| 设置与生态 | 保留已有 MCP、技能、提示词、市场、定价和设置。补 Hooks 来源及恢复、供应商导入预览/备份、会话绑定、超时与通知。CLI 更新先显示来源和版本，按明确用户动作执行，首批仅做上游支持的 Homebrew Codex 路径 | 临时目录中让两个 IDE 交替修改。原有 MCP、技能、未知字段、手填模型保留。更新失败可重试，不在运行中换二进制 |
| 本地统计 | 上游 v0.7 改为 6 种日志源的本地增量统计。复用 Web Worker 和看板，按 Java `usage/` 行为实现独立 Node 扫描进程，解析、断点、去重、缓存都放在 UI 外 | 对照固定样本验证暂停、续扫、截断、归档、重复、缺价下限、CSV 与 PNG。统计中 Gemini CLI 和 Antigravity 是两个来源 |
| VS Code 核心体验 | 保住 [package.json](../../package.json) 13 个命令、双侧栏、编辑器 Webview、SCM 提交信息、Quick Fix、选区与拖放、终端、模板、向导、语言、日志和主题。保留 `4f9aae0` 的增强模型选择、`83a317a` 的流式去重等行为 | 两个侧栏和编辑器分别测试，Quick Fix 写回前检查文档版本。终端只能在 Shell Integration 可用时拿到对应输出，任务和调试元数据单独标明 |
| 可做等价体验 | Markdown 评审批注先用编辑器选区、评论线程/装饰器，跟踪文档变更，选择目标对话，插入待发送草稿。通知点开回所属页。符号跳转用工作区符号提供器。远程用工作区扩展宿主 | 文档变化后锚点不明就提示重选。WSL、SSH、容器在工作区一侧解析 CLI、HOME 和文件，浏览器链接在客户端打开 |
| 可排除或延期 | 跳过 Swing、JCEF/OSR 补绘、IDEA 背景跟随、PSI 内部索引、IJent、JetBrains 原生预览注入和桌面浮窗实现。宠物可在 Webview 内做，旧迁移稿曾排除，建议独立列为可选，不挡聊天主线 | 未支持的入口隐藏，保留 VS 主题、自定义背景、图片预览、Markdown 评审和文件跳转等相近体验 |

## 3. 推荐的实现边界

### 上游源码怎样接入

1. **把路径所有权固定下来。** 在集成分支把 `webview/`、`ai-bridge/` 视作按 SHA 导入的上游快照，尽可能保留上游目录名和相对路径。只允许清单中的小补丁。VS 专有入口、主题、版本/变更记录、构建配置、宿主适配和测试放在共享目录之外。首轮逐项签收本地差异，记录“迁出、被上游覆盖、有意退出、待补”及回归用例。
2. **构建和品牌由 VS 控制。** 上游 Vite 固定 `https://cc-gui-webview.local/`，读 Gradle 版本并复制资源到 Java 工程。使用 VS 独立入口和构建命令，保留相对路径和 ESM，不触发上游 postbuild。用 `asWebviewUri` 转入口，保留动态分块，限制资源根，检查字体、菜单、图片和 Worker。去除 JetBrains 发布链接、更新说明和分享二维码的误植，保留第三方声明及价格表来源。参考 [VS Code Webview 资源和 Worker 限制](https://code.visualstudio.com/api/extension-guides/webview)。
3. **把协议适配收在宿主和一个页面入口。** 初期兼容上游的 `sendToJava` 调用形式，内部仍用 `postMessage`。按白名单映射回调和参数数组，逐步替换 `js_eval` 与双发。按页面代次处理 ready、重放和确认，先注入 `__INITIAL_TAB_PROVIDER__`、`__CCGUI_DRAFT_CACHE_KEY__`、`__CCGUI_PAGE_CONTEXT_READY__` 等必需状态。用宿主能力表控制入口，未知请求明确返回失败。动态事件、函数返回值和顺序单独建用例。
4. **保留扩展宿主的职责。** [extension.ts](../../src/extension.ts) 和 [MessageDispatcher.ts](../../src/bridge/MessageDispatcher.ts) 继续组织 VS 命令和路由。逐步从现有 2,232 行的 `bridge.ts` 和 2,253 行的 `HistoryService.ts` 拆出会话、进程、权限、历史、配置、统计服务。面向行为迁移 Java 的业务规则，无需让用户再装 JVM。

### 宿主改造从哪些文件开始

上游表中的 Java 路径相对于 `src/main/java/com/github/claudecodegui/`。应参考对应 `src/test/java/` 级别的行为用例。

| VS 入口 | 上游实现参考 | 先分离的职责 |
| --- | --- | --- |
| [panel.ts](../../src/panel.ts)、[bridge.ts](../../src/bridge.ts) | `ui/WebviewInitializer.java`、`session/SessionMessageOrchestrator.java`、`handler/history/HistoryMessageInjector.java` | 首屏状态、增量序号、历史分片、重载和回执 |
| [PermissionIpcService.ts](../../src/bridge/services/PermissionIpcService.ts) | `handler/CodexInteractionHandler.java`、`provider/codex/CodexInteractionRegistry.java`、`provider/codex/CodexThreadOwnerRegistry.java` | 请求归属、非阻塞问答、失效与关闭确认 |
| [HistoryService.ts](../../src/bridge/services/HistoryService.ts) | `handler/history/HistoryDeletionGuard.java`、`provider/codex/CodexNativeHistoryReader.java`，以及各渠道 HistoryReader | Kimi 的 state + wire、Pi 的 JSONL、OpenCode 的 SQLite/旧 JSON、Antigravity 的 SQLite 与步骤解码 |
| [ProviderHandler.ts](../../src/bridge/handlers/ProviderHandler.ts)、[CodexSettingsStore.ts](../../src/bridge/services/CodexSettingsStore.ts) | `handler/provider/SessionSupplierOperations.java`、`settings/CodexSettingsManager.java` | 选择会话路由、提交全局配置、管理凭据和保留模型别名分别处理 |
| [UsageStatisticsService.ts](../../src/bridge/services/UsageStatisticsService.ts)、[TokenTrackerHandler.ts](../../src/bridge/handlers/TokenTrackerHandler.ts) | `usage/UsageScan.java`、`usage/UsageParser.java`、`usage/UsageCache.java`、`usage/UsageImage.java` | 后台增量扫描、计量口径、分享图片。旧统计入口不能直接充当新接口 |

### 会话和进程怎样不串

- **身份归宿主。** 每个窗口、面板与实际会话建立绑定，切换时递增代次。发送前冻结工作区、渠道、模型、供应商、权限、线程、请求号与轮次。界面失去焦点不能改变请求归属。标题、停止、权限和历史都不能回落到“当前激活页”。
- **区分页面重载与宿主重启。** 页面重建可接回仍在运行的任务并作废旧页面回执。宿主重启时，编辑器页用 WebviewPanelSerializer 和持久状态恢复，侧栏由 ViewProvider 重新绑定。先核对原生线程，无法证明仍有效的审批作废，不自动重发。参考 [VS Code Webview 生命周期](https://code.visualstudio.com/api/extension-guides/webview)。
- **分开数据和控制。** 先以每个活跃会话绑定及渠道懒建独立常驻运行时，覆盖 Claude、Codex、Grok、ZCode、Antigravity，设闲置回收及并发上限。Kimi、OpenCode、Pi、OMP、DSH、MiniMax 经 `channel-manager.js` 单次执行，按渠道传 stdin 和环境。DSH 还要取消 host 的会话，停止本地子进程不够。避免在普通发送队列后排入取消、审批、Claude 插入或 Codex 交互。
- **显式处理后台事件。** 路由 `codex_event`、`idle_shutdown_request`、后台续轮和插入结果。Codex 匹配 `channelId / sessionEpoch / runtimeGeneration / threadId / turnId`，使用宿主维护的 interactionKey，按 dialogToken 和 deliverySequence 去重。保留旧 SDK 目录中可用的 CLI，按 CLI 能力决定是否提供异步问题。
- **权限单独校验。** `executionScope` 的两个 UUID 用于关联绑定和轮次，不能当授权。保留 VS 现有弹窗草稿、时限、重载重放与确认。无 scope 时只允许由独占进程确定归属，无法判定就拒绝。受限工作区禁用项目配置、Hook 执行和未经信任的启动，按宿主实际 cwd 校验。参考 [Workspace Trust](https://code.visualstudio.com/api/extension-guides/workspace-trust) 和 [远程扩展](https://code.visualstudio.com/api/advanced-topics/remote-extensions)。

### 数据保护要早于界面切换

- **配置。** 两端会写 `~/.codemoss/config.json` 及 CLI 的配置。现有 [CodexSettingsStore.ts](../../src/bridge/services/CodexSettingsStore.ts) 会把非空供应商 TOML 整份写入。区分会话选择与全局切换，前者绝不写全局。后者读取最新文件、合并指定字段、校验、原子替换，失败恢复原文件及激活项。检测并发修改，遇冲突停止，别用旧快照覆盖另一个 IDE 的新写入。支持自定义 Claude 目录和 CODEX_HOME。备份导出显式说明敏感字段，普通日志与测试快照不含凭据。
- **历史。** 按工作区、渠道、原生会话 ID 定位具体记录。删除前确认匹配唯一、没有其他页或 CLI 正在写入，回传 requestId 和逐条结果。停用按内容包含 ID 的删除，路径不确定时只读。历史恢复默认可自动加载，提供手动与超时重试，参考上游 5–120 秒范围、默认 30 秒。
- **文件。** [DiffService.ts](../../src/bridge/services/DiffService.ts) 在逆向还原失败时可能整文件恢复 HEAD，[FileHandler.ts](../../src/bridge/handlers/FileHandler.ts) 的刷新会调用 revert。改用确认过的修改前后快照和文档版本。检查路径、工具调用、创建凭证、脏文档和当前内容，无法唯一逆转时只显示冲突。项目外只读。禁止自动丢弃用户改动。
- **统计。** 先保留旧入口供回退，新缓存独立版本化。按上游规则从可用日志重建，无法恢复的旧 TokenTracker 聚合值要明确告知，不静默合并、不卸载用户的 CLI。处理只读数据库、缺少 SQLite/Zstd 时的部分可用状态。预览、导出和复制使用同一份汇总，不上传聊天或路径。

## 4. 交付顺序和停止条件

下表是单人熟悉两端代码时的初步工程估算，单位为人日，包含模块回归。未计市场审核、等待第三方和可选宠物。按首次样板实测重新估算，尤其看双页隔离和原生 Codex 的成本。阶段可并行，依赖关系优先于日历。

| 阶段 | 主要工作 | 交付门槛 | 人日 |
| --- | --- | --- | ---: |
| A 旧版止损 | 修现有类型错误，覆盖危险的撤销、历史删除、配置写入，建立 CI 和脱敏夹具 | 旧版能独立出修复版，临时 HOME 和脏文件负例通过 | 3–5 |
| B 会话与协议 | 建立面板归属、握手、多参数、失败回执、能力开关。用旧 UI 先验证，再以 v0.7 入口做最小试验 | 双页并发、切换、重载、迟到回调、超时和失效审批通过 | 6–10 |
| C Claude 样板 | 接入固定快照、VS 构建和常驻进程，在隔离预览包验证完整对话 | 验证最低版 VS Code 和 VSIX 内的运行依赖。双侧栏与编辑器能发、停、审批、续聊、重载，插入指令有成功或拒绝反馈 | 6–10 |
| D Codex 主线 | 原生 CLI、事件路由、权限/计划/审查、目录、MCP、技能、历史和差异 | 无 SDK 的新装和旧版升级都能启动，模拟旧 CLI、忙碌、断线和双页抢占 | 10–16 |
| E 历史和聊天体验 | 分页、提问目录、恢复、工具卡、队列、RTL、图片、批注、导出和性能 | 上游乱序用例、长对话和低宽度交互通过，重载不重复发消息 | 8–14 |
| F 全渠道 | 补齐另九个渠道，优先保证原有八个可用，再开放 Antigravity。恢复条件化历史、额度与 CLI 更新 | 每个渠道有能力表、夹具和支持项验收，旧渠道无静默回退 | 8–14 |
| G 配置与统计 | 供应商、Hooks、配置目录、六源统计、分享、兼容旧存储 | 临时配置并发和迁移回滚通过，断点恢复、缺价与导出核对通过 | 8–14 |
| H 发布和复演 | 审查剩余协议差异、三平台 VSIX、远程环境、旧版升级/回退、下一版跟版演练 | 每项有通过证据、明确降级或豁免，能从上次基线生成完整下一版差异 | 5–8 |

**建议先预算 A–C 的 15–25 人日**，完整主线粗估 54–91 人日。B 完成后，历史 UI、其他渠道、配置和统计可按契约分开推进。A 可以独立发布 0.2.x。B–G 使用隔离预览包，每个会话只使用一套前后端，不向同一份历史双写。未达标的功能在预览中隐藏，旧稳定版保留。只有 H 通过才标记“对齐 v0.7 的适用能力”。编号现按[跟版约定](sync.md#导入与回放)执行。

**预览与回退。** 仅换扩展 ID 或 Profile 仍会共享用户目录。预览验证默认用独立 HOME、CLI 数据目录和工作区副本，再专测共享写入。若出现跨会话显示、过期授权生效、用户文件或配置异常变化、重复发送、升级后读不到旧历史，立即停止放量，关闭对应新入口，等待或取消所属任务并释放运行时，切回整套旧包。缓存可重建，恢复配置前先检查是否已被外部修改。禁止只退 UI 或把历史文件倒回旧副本。

## 5. 迁移前的验证记录

在 macOS、Node 24.22.0 上从上述提交导出独立临时副本，复制本机已安装依赖，隔离 HOME。以下为此次结果，未声称已在干净 CI 或用户账号环境通过。

| 检查 | 实测结果 |
| --- | --- |
| VS 扩展测试，包含 `src/**/*.test.mts` 和已有 `scripts/*.test.mjs` | 398 通过。现有 `test:ext` 仅覆盖 `src/__tests__`，漏掉 `subagentSidechain.test.mts` 和独立流式回归 |
| VS ai-bridge | 737 通过，1 项依赖外部 Claude SDK 的图片集成测试跳过 |
| VS Webview 和 `npm run build` | 151 个测试文件、1,275 项通过，构建成功，有大分块警告 |
| VS 根目录 `tsc --noEmit` | **14 个既有错误**。9 个 TS5097 涉及 .ts 导入，3 个 TS2339 在 `skillToggleCorrelation.ts`，2 个 TS2322 在 `bridge.ts` 和 `sessionTemplate.ts`。esbuild 构建没有拦截它们 |
| JetBrains 选测 | 会话控制、window callbacks 及乱序相关 16 个文件、683 项通过。daemon 取消、CLI-only 和 channel-manager 协议 12 项通过 |
| 上游 UI 可移植性 | 在上游副本预生成版本，单跑 `vite build --base ./`，成功生成 ESM 入口与 128 个资源目录条目。证明可改资源基址打包，尚未证明新版能在 VS Code 内启动 |
| 跟版工具 | 临时双仓库测试通过，实际重跑 0.5.6 → v0.7 和 v0.6.9 → v0.7。批删实验替换底层删除方法，未接触用户数据 |

**初始审计未验证**真实 IDE 双页交互、打包后安装、Windows/Linux/WSL/SSH/容器、真实 CLI 登录、Java 全量测试和两端同时写配置。当时只产出审计、方案及只读工具。A–F 的后续结果见上方执行文档。后续测试要求见[跟版流程](sync.md)。
