# 05 · E 长对话、历史恢复与聊天交互

本地开发完成 · [人工验收待确认](../verify-history-chat.md) · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**交付目标**　在 Claude 或 Codex 回复期间跳到尚未加载的旧提问，查看当时的附件、工具和回复，再回到最新消息。整个过程不丢字、不重复发送、不改变另一个页面的会话。预计 8–14 人日。

## 开工条件与分工

- [x] B 已提供按页路由、切换令牌和展示回执。C 的 Claude 和 D 的 Codex 已可续聊。拿到 [D 阶段](04-codex.md) 的线程列表、读取、空页和失败样例。
- [x] E 负责两渠道共用的历史加载、显示和交互。Codex 原生数据由 D 提供，其他渠道在 F 接入同一套接口。删除和撤销沿用 A 的保护。
- [x] 录制改动前的同机性能基线。准备同文不同图、跨页工具、延迟快照、两个工作区和中文输入法用例。按消息清单 E 核对 27 项，另记不经过 Handler 声明的评审回执。

## 实施单元

- [x] **E1** `feat(history): page turns without replacing live messages`
  从 `src/bridge/handlers/HistoryHandler.ts` 和 `src/bridge/services/HistoryService.ts` 接入按轮分页，区分会话列表游标和会话内游标。首屏只显示最近一段，前插旧页保持视口。验证请求归属与分片完整性，等待本页确认呈现后标记完成。丢片保留可重试游标。
- [x] **E2** `feat(history): restore sessions with cancellation and retry`
  支持自动加载、手动加载、取消和超时，默认 30 秒，范围 5–120 秒。切会话、重新绑定或恢复被新消息抢先时，废弃旧请求。无权限、日志暂不可读和记录已删除各有不同提示。验证错误提示不会清空正在回复的内容。
- [x] **E3** `feat(history): navigate questions across pages`
  对接上游 `webview/src/hooks/useHistoryDirectory.ts` 和 `useHistoryLoader.ts`。完成日期分组、收藏、按标题或 ID 搜索、目录定位和返回最新。标题重生成不能覆盖并发手动改名。Git 远端匹配默认关闭，启用后只扩展查找范围，移除 URL 凭据，仍按原工作区限制写操作。
- [x] **E4** `feat(chat): preserve queued drafts and grouped tool results`
  核对上游 `useMessageQueue.ts`、`useAppChatController.ts` 与回调。编辑、拖动和立即发送均保留原消息身份与附件。立即发送等待当前轮确认结束，拒收时保留手动重试。工具按调用 ID 归组，同文件多次编辑合并展示，展开或折叠不改变底层撤销范围。
- [x] **E5** `feat(chat): adapt attachments zoom and notifications to VS Code`
  协调 `ClipboardHandler.ts`、`FileHandler.ts`、`SettingsHandler.ts` 和 `src/panel.ts`。异步粘贴绑定目标草稿，预览本地图片前检查路径范围。外链交给系统浏览器。只缩放消息区，保留字号设置、RTL 和代码方向。按焦点与声音偏好通知，点击返回所属页。
- [x] **E6** `feat(review): hand off Markdown comments to a selected chat`
  用 VS Code 选区、评论线程或装饰器关联原文、范围与文档版本。选目标会话后，通过 `artifact_review_ready` 和 `artifact_review_ack` 或等价回执只插入一份草稿，由用户决定发送。原文变到无法定位时提示重选。验证 Markdown 和 JSON 保存、失败与取消。
- [x] **E7** `test(chat): cover history races and long conversations`
  固化下表中的乱序、滚动和窄屏场景。按上游 `docs/testing/chat-performance.md` 对比 1,000 和 10,000 轮、连续 30 次尾更新。记录恢复耗时、更新 P95、滚动间隔及峰值内存。发现相同样本可复现的退化时先定位再合入。

## 验收与回退

在空环境的测试副本中执行。遵循本轮禁止 GUI 自动化的要求，保留上游样本规模和连续更新次数，采用 Node 和 happy-dom。没有运行浏览器、Playwright 或 VS Code 界面测试。

```sh
npm run prepare:webview
(cd webview && ./node_modules/.bin/vitest run src/hooks/useHistoryDirectory.test.ts src/hooks/useMessageQueue.test.ts src/hooks/windowCallbacks/ src/useAppChatController.test.tsx)
node --test scripts/*-e.test.mjs
node scripts/benchmark-history.mjs
```

参考上游 `webview/e2e/turn-directory.spec.ts`、`message-queue-edit.spec.ts` 和 `chat-zoom.spec.ts`。真实预览包还要逐项验证。

| 操作 | 通过条件 |
| --- | --- |
| 连发两次“继续”，各带不同图片，发第二次前延迟旧历史回包 | 两个回合和附件各自保留。前插旧页后返回最新，正文与思考完整 |
| 取消恢复后切页并发送，再放行旧结果 | 当前页内容、标题和草稿不变，原页仍可重试 |
| 两个 worktree 共用远端，先关再开同仓历史匹配 | 默认列表隔离。开启后能发现同仓历史，不能跨目录撤销，日志中无凭据 |
| 拖动带图的排队消息，点击立即发送，模拟桥接拒收后手动重试 | 保留完整附件和消息顺序。刷新模型目录不会自动重发，手动重试只执行一次 |
| 320 px 侧栏和宽编辑器分别做输入法选词、粘贴、缩放、RTL、暗亮切换 | 无误发送、附件串页或控件遮挡，代码保持从左向右 |
| 评审中修改原文，重复送达回执，再取消导出 | 不错挂、不重复插入、不自动发送，取消后可重新导出 |

按提交分别关闭出错的目录、自动恢复、批注或预览入口。若出现历史覆盖、串页或重复发送，停用候选包，回到 D 的完整预览包。保留原始 CLI 日志与草稿，只重建可再生的索引。

## 执行记录

2026-12-17，`feature/0.2.1` 从 D 最终提交 `4ac60ee` 开始，候选代码截至 `4c288eb9ed840b0810d967dd3f3d7536f22c51cf`。JetBrains 只读快照 `2a88d5f6e9331f6fe909f63edede17113db4cda3` 保持不变。只开放 Claude 与 Codex。未修改 0.2.0 版本号，未推送、发布或开始 F。[补丁清单](../candidate/patches.json)和 [27 项协议及直接回执](../v0.7-events.md#e-预览协议实测范围)记录与固定来源的差异。

### 方案与复核依据

先核对 B 的 PageChannel、ChatSessions 与页面代次，C 的 ClaudeStream 和配置目录，D 的 CodexHistory、原生写者和文件凭据。保留上游 React 的聊天窗口、按日期归组和筛选、目录、队列、评审数据结构。宿主拥有工作区与会话证据，只有当前页面能确认呈现和输入交接。E 新增服务放在 `src/bridge/services`，VS 专用消息适配与测试放在 `vscode-webview`。大文件 `bridge.ts` 负责组装和生命周期，`HistoryService` 保留现有历史解析及证据入口。共享目录的改动按 16 组登记。

| 单元与提交 | 决定点和数据边界 | 撤掉修复会失败的回归 |
| --- | --- | --- |
| E1 · `3ea1df8` | 两渠道先验证和索引历史，HistoryTurns 只把最近 30 轮交给实时 transcript。旧页按 64 Ki 个 UTF-16 码元分片，前插保留阅读锚点。只有匹配实际页面的提交和呈现双回执推进游标 | history-pages-e 首批原来发送 130 条，现为 60 条。historyPages 的重复片、丢片重试、旧页及流式位置断言 |
| E2 · `e760371`、`4750f2e`、`51dbaf7`、`4c288eb` | HistoryRecovery 按项目、工作目录、渠道和配置根校验宿主书签，忽略页面给出的会话目标。自动、手动、取消、超时和新发送抢先，只有原页面仍拥有读取才提交。恢复与重载共用标题回放 | history-recovery-e 覆盖连续两次重载、拒收仍能恢复、超时、权限、缺失、晚回执。修复前冷启动 Claude 未回传手动名，Codex 恢复了原生旧标题 |
| E3 · `39af8ec`、`b090053`、`f3fdeaf`、`81f1bce`、`2cc87ba` | 目录按轮号和消息 ID 单独预览。PreviewAnnotations 串行提交带列表证据的收藏、改名。Claude 重生成用首末提问在本地生成，避免模型请求和 CLI 日志追加。GitRepository 只读本地 Git 元数据，清除认证与查询串，RepositoryHistory 只预览同仓文本，原项目仍拥有写权限 | history-annotations-e 复现延迟生成与手改冲突、过期列表与重复收藏。repository-history-e、repositoryHistory 覆盖越界、URL 凭据、worktree、过期预览及关闭设置 |
| E4 · `e4743dd` | 队列保留身份、引用和附件。立即发送要等停止确认及原轮结束，拒收后只允许手动重试。工具按调用 ID 合并结果，编辑分组只改变展示，不改变撤销证据 | messageQueue、chatInteraction.integration 覆盖同文不同图、拖动、重载、坏回执和分组展开 |
| E5 · `dc598b2`、`d4d4e71`、`1899b06`、`c5269e4` | 粘贴读取绑定到草稿，FileHandler 检查本地图，外链限 HTTP(S)。消息缩放和字号各自确认。ChatNotifications 按焦点与偏好通知，旧页点击不揭示新聊天 | chat-interactions-e、notifications-e、interactions、markdownInteraction 检查链接、越界、切页、设置拒收和双向排版 |
| E6 · `272c68e`、`723d683` | MarkdownReviews 保存原文和版本，变化后只接受唯一原文重定位。目标页对同一批注只确认一次，保留为草稿。reviewExport 通过同目录临时文件和独占新文件发布，取消、冲突不覆盖旧文件 | markdown-reviews-e、review 覆盖重复送达、移除、切会话、版本歧义及 Markdown / JSON 保存失败 |
| E7 · `0430634`、`12a296d`、`e368047`、`e3c1f45`、`776f0a9` | 独立离线环境、成品回归、宽窄模拟与压力样本。VS 关闭上游额外的数字重绘回执。Codex 会话读取从 100 页调整到 256 页，仍检查每一页和绝对期限，列表上限不变 | longHistory 实际通过 pageBootstrap、BridgeServer 与 React 查看第 17 轮，前插时持续接收四段流。原 100 页上限无法处理 10,000 轮加末尾提问和空中间页，history-pages-e 现可查首轮 |

### 性能与样本

macOS arm64，Node 24.22.0，npm 11.19.1。改动前先在 `4ac60ee` 的独立导出录制基线。对照上游 `docs/testing/chat-performance.md`，每轮一问一答，末尾另有待回复提问，连续 30 次累积尾更新，每次核对可见文本。每种规模预热一次再测三次，展开四次，触发模拟滚动并等待 requestAnimationFrame。每次运行分别取恢复中位数、90 次更新及滚动间隔 P95、更新后采样的进程 heapUsed 峰值。为控制机器负载波动，D/E 交替三组，表中是三组各项的中位数。恢复从已归一化的行开始，包含 E 的分轮、序列化和 React 提交。**不含 CLI、磁盘耗时或真实布局，滚动间隔不是显示帧率，堆采样不代表整个 VS Code 内存。**

| 渠道与轮数 | 恢复 ms，D → E | 更新 P95 ms | 模拟滚动 P95 ms | 采样堆峰值 MiB |
| --- | ---: | ---: | ---: | ---: |
| Claude 1,000 | 17.16 → 7.90 | 5.87 → 4.49 | 5.90 → 4.71 | 338.67 → 302.47 |
| Claude 10,000 | 82.13 → 7.45 | 15.76 → 4.00 | 21.61 → 4.02 | 570.34 → 413.74 |
| Codex 1,000 | 15.55 → 8.04 | 5.00 → 3.71 | 5.02 → 3.74 | 316.84 → 254.79 |
| Codex 10,000 | 86.88 → 8.70 | 16.88 → 3.93 | 16.91 → 3.95 | 478.64 → 356.54 |

表中 E 采样点为 `776f0a9`，后续修复仅涉及恢复标题及提示。单次独立复测出现 Claude 1,000 轮更新 P95 10.61 ms，交替复测未能稳定重现退化。复跑时将两份源码独立导出，分别准备三处依赖，进入各自根目录执行同一个 E 仓库的 `node /绝对路径/scripts/benchmark-history.mjs`。核对 D 输出 `paged:false`，E 为 `paged:true`。脚本只在测试副本独占创建测试入口并在完成后移除。发现早期一次 E 探测相对目录错误时已舍弃该次结果，改由启动脚本检测被测导出内的 HistoryTurns。

### 隔离检查与成品

所有运行从空环境指定临时 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR、临时目录和缓存。使用合成项目、历史、图片、评审及本机回环服务。桥接各测试自行替换 HOME 时清除继承的渠道覆盖。源代码来自 Git 导出，三棵依赖由锁文件安装。未使用用户账号、原生历史、个人配置或真实模型额度。未运行任何 GUI 自动化。

| 检查 | 实际结果 |
| --- | --- |
| 专项 | 执行前述 Vitest 17 文件 555 项，`node --test scripts/*-e.test.mjs` 42 项，均通过。模拟宽度 320/960、IME 229、队列指针拖动、亮暗和 RTL。合成 Codex 8 秒延迟下验证取消与 5 秒超时，去掉延迟后恢复 72 轮，旧结果不产生第二份窗口 |
| 回退基线 | `npm run check:baseline` 退出 0。B 宿主和脚本 544、桥接 748、前端 1,353 通过及构建成功。未指定外部 SDK 的图片集成 1 项跳过 |
| `npm run package:history` | 退出 0。宿主 tsc、Webview 测试和生产类型、VS 适配层类型、宿主及前端生产构建通过。打包时宿主及脚本 695、桥接 2,487、前端脚本 6、Webview 4,375、VS 适配 78，合计 7,641 通过，0 失败。保留依赖弃用和 Vite 大分块警告 |
| 默认桥接跳过 29 | Windows 专属 17，缺少 reasoning 记录的捕获样本 1，需显式指定 Codex CLI 9、Claude SDK 2。后两组使用独立安装另跑。矩阵包含重复测试，不能直接相加 |
| Codex CLI | 采用 [D 的双版本命令](04-codex.md#执行记录)。0.146.0 通过 475，跳过 Windows 路径及 5 个新版异步能力。0.163.0 通过 480，跳过 Windows 路径 1。每版 CLI 在源码和最终解包的 VS 宿主另各通过 2 项回环测试，覆盖原生计划问答、冷恢复、归档与项目隔离 |
| Claude Agent SDK | 0.3.182 和 0.3.311 分别指向独立安装的 sdk.mjs。设置 CLAUDE_COMMAND_TEST_SDK_PATH、CLAUDE_IMAGE_TEST_SDK_PATH，运行 commands 和 images 两个集成文件。各 10 项通过，无跳过 |
| 来源和审计 | `check-patches.mjs` 核对 2 棵树、样例和 95 条路径。实际跑两个只读区间时发现 SettingsHandler 的共享偏好声明不被旧审计识别。`bf0571a` 增加限定格式的静态解析及对未知表达式拒绝测试，复跑宿主和脚本 696 项通过。其余套件不变，最终分项合计 **7,642** 项通过 |
| 解包 | E、D 的 `unzip -tq` 通过。E 共 413 项。ESM、CSS、图片、字体、内联 Worker、运行时依赖、sql.js WASM 与 daemon ready / heartbeat 全部通过。打包内 16 组 87 项。追加 `69072c5` 真实注册入口的序列化和侧栏恢复测试后，Node 20.20.2、24.22.0 各自重新检查同一 VSIX，分别 16 组 **88 项通过**，无失败和跳过。两个补测提交只改脚本，不改变包内代码 |
| 无界面安装及回退 | VS Code 1.147.0 arm64。默认、legacy 独立安装成功，第三个合成环境 `--force` 安装 D → E → D。5 次均核对 411 个原文件，package.json 仅允许安装器添加 __metadata，另有 .vsixmanifest。前后 D 与 E 的宿主文件散列分别符合对应包。合成 config.toml 字节未改变。没有启动界面 |

### 安装包和待验边界

- 根目录 `ccgui-phase-e-preview.vsix`，5,028,207 字节，SHA-256 为 `a8990ec76194fadebf0bd07f60641851e78138f30fd749c10e6a48842e33de55`。在准备好三处依赖的独立源码导出执行 `npm run package:history`。同名文件禁止覆盖，可用 `npm run package:preview -- ccgui-e-recheck.vsix`。离线启动器固定读取标准文件名。
- D 原包 `ccgui-phase-d-preview.vsix` 保留，SHA-256 为 `e6a0fe4028a2a9ca7c154c66baa3f57e20e92ad687f2a37f88ec2f3b018dba80`。C 原包 SHA-256 仍为 `3784f17e66d69158f99e7a4313e5ee88dbc68bdc1737bf5ff9bb83edcb6934c2`。退出候选窗口后运行 `npm run try:codex` 独立回退。不要将测试包直接装进个人配置。
- 页面只传近期窗口和用户索取的旧页。宿主仍需完整验证和索引会话，图片非常多、日志极大或原生读取过慢时可能占用较多内存或超时。Codex 单次原生请求仍可早于总超时失败，缺少可信错误分类时统一提示暂不可读。Claude 同仓发现只读前 64 KiB，缺少可信 ID 或工作路径则不列出。原生历史删除继续沿用 D 的关闭状态，文件撤销仍需已有逐项证据。
- 启动器 `npm run try:history` 和 `npm run try:history -- --legacy` 交给用户执行。[20 步人工自测](../verify-history-chat.md) 全部待验。未测试真实账户、跨平台 IDE、VS Code 1.85、WSL、SSH 和容器。后续复用 HistoryTurns、HistoryRecovery 与合成样本时仍需逐渠道验证。停止在 E，等待人工验收。
