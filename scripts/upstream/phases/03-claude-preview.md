# 03 · C 接入上游快照，验证 Claude 双页对话

C1–C5 已开发 · 待人工验收 · [自测和回退](../verify-claude-preview.md) · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**交付目标**。在独立预览 VSIX 中，用上游 v0.7 的界面和 Node 桥接服务完成 Claude 的发送、审批、停止、当前轮插入、重载与续聊。先证明 [B 的归属规则](02-sessions.md) 能支撑真实进程。其余渠道在预览中明确关闭，稳定分支保留 A 的原有渠道。

勾选项指代码、审查和离线证据。下方验收矩阵中的真实 IDE 行为全部待人工确认。

## 开工条件

- [x] 确认可回到 A 的完整候选包。B 双页隔离测试已过，旧版关键行为有回放用例。预览使用工作区副本、独立用户目录和专用 CLI 配置。不要让两个版本同时写同一条真实会话。
- [x] 目标固定为 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。若上游已更新，登记后续候选，本轮继续使用已选提交。
- [x] 运行 [sync.md 的首次盘点](../sync.md#1-今天就能复核)。VS 参数改成完成 B 后的提交，另保留上一轮历史基准结果。先分类本地变动，再导入上游。

## 实施单元

### C1 · `test: capture VS Code behavior before importing shared sources`

- [x] 对 `localOnly`、`diverged` 的每组路径登记保留行为、移到何处、对应测试、由哪个阶段完成。至少覆盖主题/语言、选区、拖放、上下文、流式去重、队列、历史恢复、权限重放、启动与进程回收、A 的保护行为。
- [x] 把需要长期保留的 VS 专属测试放到共享目录外。记录两个上游目录的原始 tree ID、来源 SHA、补丁清单与预览构建入口，不推进已验收点。
- [x] 为 A 的回执逻辑准备新版协议映射。没有完成适配的写操作在预览中关闭，即使上游界面带有该按钮。

### C2 · `build: package pinned upstream sources with a VS Code entry point`

- [x] 按本次要求在 `feature/0.2.1` 上集成，使用新建临时目录准备精确快照。取材命令如下，只写入新建的临时目录。检查差异和路径后再形成候选提交，不能向现有仓库直接解压。

```sh
jb="../jetbrains-cc-gui"
target=2a88d5f6e9331f6fe909f63edede17113db4cda3
stage="$(mktemp -d)"
git -C "$jb" rev-parse "${target}:webview" "${target}:ai-bridge"
git -C "$jb" archive "$target" webview ai-bridge > "$stage/source.tar" &&
  tar -xf "$stage/source.tar" -C "$stage"
```

- [x] 保留两个目录的原名，按清单迁出 VS 专有入口。VS 构建从自己的 package.json 和 CHANGELOG 生成版本、语言与品牌信息。跳过上游读取 build.gradle 的 prebuild 及写 Java 资源的 postbuild。同步更新根构建命令和 CI，替代 A 中旧 Webview 的构建调用。
- [x] 修改 `src/panel.ts` 的资源映射。保留 ESM 模块与动态分块，核对相对基址、CSS、字体、本地图片、内联 Worker 和 CSP。不要把 JCEF 域名作为资源来源。身份和草稿相关种子先于 React 初始化。
- [x] 在 VSIX 中核验 smol-toml、yaml、sql.js 与 WASM 的运行路径。排除测试、夹具、脚本和多余平台资源。无服务时页面也应显示可理解的未就绪状态。

### C3 · `feat: own Claude runtime and control messages per session`

- [x] 在 VS 宿主区分常驻调用、单次命令与控制消息，本阶段只启用 Claude 常驻通路。懒启动，空闲时按 token 响应 `idle_shutdown_request`。新请求到达时取消过期的退出请求。
- [x] `src/bridge.ts` 负责调用适配接口。宿主根据工作区信任与实际 cwd 决定配置来源，按会话冻结运行参数，避免重复注入选区和终端内容。支持自定义 Claude 配置目录和 Ultracode 的能力判断，G 复用这套目录解析。
- [x] 由宿主创建并校验 `executionScope` 与当前绑定、轮次的关系，沿用 B 的审批和回放机制。不能从关联字段推导授权。进程崩溃后清理待处理状态，禁止自动重发。

### C4 · `feat: restore Claude streaming and in-turn steering in the preview`

- [x] 适配 `webview/src/main.tsx`、`hooks/useMessageSender.ts` 和 `hooks/windowCallbacks/` 的流式回调、快照修订和重载。验证后台续轮、思考块、工具结果、手动标题、compact 摘要与附件位置。
- [x] 接通 `steerCapabilitiesRequest`、`steer_message` 与 `claude.getCapabilities`、`claude.steer`。只向当前前台轮次插入，区分已送达、下一轮、未确认。能力不足或拒绝时保留草稿和队列，不重复执行。

### C5 · `test: exercise Claude in the packaged two-panel preview`

预览快照依赖安装完毕后，在 VS 仓库根目录先跑以下离线检查。再运行 B 的路由与 A 的保护测试。最后安装真正的 VSIX。

```sh
node --test ai-bridge/daemon.cancellation.test.mjs ai-bridge/services/claude/steer-service.test.js ai-bridge/services/claude/steer-ledger.test.js ai-bridge/services/claude/project-trust.test.js
```

| 操作 | 预期结果 |
| --- | --- |
| 最低声明版本 1.85 和当前稳定版激活，打开双侧栏与编辑器页 | 无白屏或资源错误，缺失终端事件时可降级。类型包的版本不能代替实测 |
| 两页同时发送不同附件，P 页等待权限，Q 页停止 | P 继续等待且只接受自己的回答，Q 可继续新一轮 |
| 当前轮插入后重载，旧 CLI 再测一遍 | 新版显示真实送达状态和原位置，旧版安全保留队列 |
| 断开进程后重连，空闲退出时发起新任务 | 不串页、不自动重发，能明确识别连接失败并重新发起 |
| 尝试未适配的渠道或配置操作 | 页面给出明确状态，没有隐式执行或落盘 |

**通过与回退**。交给 D 的是可安装预览包、进程控制接口、来源记录及测试证据。页面与运行时版本不匹配、串流或权限丢失时，停止预览并回退到整套 B 或 A 构建。禁止混搭新旧目录。保留失败夹具供下次复测。

## 执行记录

2026-12-16 · macOS arm64 · `feature/0.2.1`。开始为 `95e2d43897b91abd94c1e73b0eb568a1e47fda48`，C5 可执行代码与自测脚本截至 `65c03e0285db3b91c11e59a6561d206d0de92054`。之后单独提交执行文档。未建立分支或 worktree，未推送、发布或推进 D。版本保持 `mossx.vscode-cc-gui@0.2.0`。

| 单元 | 本地提交 | 主要变化及回归 |
| --- | --- | --- |
| C1 | `5a3d8de` | 重跑历史和 B 两套基准各两个区间，16 组 769 条路径决定及指纹。迁出 VS 拖放和变更记录入口。inventory、audit、旧整包回放 |
| C2 | `25c7d52`、`00b630b` | 原树单独提交。VS 构建、身份种子、语言、主题、草稿、CSP、分块和整包回退另交。preview-resources、page-protocol、vsix |
| C3 | `9fd1df5`、`a748135` | 常驻进程所有权、绑定配置、信任、审批作用域、能力开关。限制计划文件自动授权与非 Claude 模板。runtime-c、runtime-c-plan、preview-host |
| C4 | `6a8a5b0`、`69dc5c5` | 快照、后台任务、停止、队列和插入、标题与历史。补上后台续轮阻止空闲回收的竞态、原生插入账本与 compact 边界。stream-c、steer-c、history-c、steer-history-c、chat |
| C5 | `7c943d5`、`0c6e481` | 上游所需外部夹具、隔离测试、VSIX 真实入口和三页面验包、固定补丁复现 |
| C5 复审 | `5404bde`、`65c03e0` | /context 按弹窗收敛、断流后进程强制回收，手测脚本接受独立 CLI。preview-host、runtime-c、runtime-c-integration、preview-launch |

### 取材与边界

- 只读核对 JetBrains `v0.7` 的 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。发现 HEAD 已为 `768d91f6e379ffccdf7acd849314568cbff7574c`，留待后续。`webview` 原树 `939b3e88aea2b30c09d246f3ed7a68875e020646`，`ai-bridge` 原树 `2c7dda56f4c87becf52df31cbffcbbe2977f83db`。保留 [四轮审计](../candidate/reports.json)、[行为清单](../candidate/README.md)、[补丁及退出条件](../candidate/patches.json)。`lastVerified`、`lastPublished` 均未推进。
- 上游 Java 负责的页面回调、进程调度、权限、历史和设置在 VS 宿主实现。JCEF 重绘与资源域名、Gradle、IDEA 背景和桌面窗口不进入 VS 包。VS 以 `vscode-webview/build.mjs`、`webviewHtml` 和 `pageBootstrap` 承担加载。动态分块、样式、图片、字体和 Blob Worker 保持本地引用。
- 扩展激活明确选择 Claude 预览。`ClaudePreviewHandler` 先拒绝未经适配的入口。B 的十渠道行为留在完整回退包；当前源码保留可复用的宿主服务及基线测试，不对预览开放单次命令、多渠道切换、配置管理、历史删除、文件撤销、自动安装或统计写入。见 [消息清单](../v0.7-events.md#c-预览协议实测范围)。
- `ChatSessions` 对原生会话串行化写入，`PageChannel` 管文档、绑定及回执。只有焦点类命令读取激活页，已有请求依据绑定、子进程、请求号和轮次路由。`DaemonPool` 只在需要时启动。空闲 token 单调递增，忙时取消，确认退出前先解绑。后续新任务可启动新进程，旧输出无权落入新轮。
- 可信目录以工作区与 cwd 的真实路径交集为准。用户级 Claude 配置目录及 CLI 路径绑定到会话，单轮模型、权限、上下文在发送时确定。配置切换后需新建会话。审批由 `PermissionIpcService` 创建 scope 并复核进程命名空间、请求、会话、弹窗 token 和期限。重载只回放仍有效的请求。计划自动授权限制在工作目录内无别名的普通 PLAN.md。
- `ClaudeStream` 和 `ClaudeStreamTranscript` 对齐增量和修订。使用同一快照恢复重载、工具、思考及后台续轮。插入经过能力探测和单独终态回执，未确认不自动发送，匹配时可补正。`ClaudeHistoryRows` 以原生会话、UUID 与活动分支恢复插入位置和 compact 摘要。手动标题有优先级。历史校验失败保持原会话。

### 质量与安全复审

| 检查 | 结论与可复现的负例 |
| --- | --- |
| 两套消息与消费者 | C 的聊天数据走快照及注册回调。只有一个页面启动入口。stream.integration 与 chat 检查重复片段、乱序、队列交接及拒绝时附件仍在。旧渠道代码仍需在后续逐步收敛 |
| 身份、权限与写入 | runtime-c-integration、dialog-routing、history-c、preview-host 验证错页审批、替换页面、跨目录链接、旧令牌、错误渠道和无证据写入均不能改变目标 |
| 进程及生命周期 | runtime-c、daemon-pool 检查无效 token、并发新任务、停止超时、断流后仍存活的旧进程。误回收后台轮的用例在 C3 暴露、C4 修复。崩溃清理待办，不自动重启重发 |
| 请求归属 | 复审时先重现 /context 将 SDK 请求号当作页面请求号的错误，以及断开后子进程仍存活。修复后 26 项针对性回归通过，真实 daemon 读取另有测试 |
| 维护成本 | 共享目录限 52 条已审路径，CI 从原树实际回放。删去临时清单内任一路径会触发检查失败。未借用新类型豁免。原始导入的 7 个文件共 10 处空白告警保持原样，`git diff --check 25c7d52 HEAD` 覆盖其后所有适配且干净 |

### 验证结果

隔离 Git 导出后，三处分别按锁文件执行 `npm ci`。验证环境清除继承的服务凭据，使用临时 HOME、CLI 配置和合成工作区。测试不登录真实账号，不消耗真实配额。运行时验证与界面验收分别记录，不叠加重复项。

| 证据 | 实际范围 |
| --- | --- |
| A 历史提交 `c19d68abd30f4547e19bec8130aa23b8bbb8db14` | 470 宿主、738 桥接、1,298 前端通过。1 组外部 SDK 跳过。根目录缺少 A，已通过独立导出恢复 |
| B 全量复验 | `npm run check:baseline` 与独立构建通过。544 宿主、748 桥接、1,353 前端。另带外部 SDK 重跑桥接 757 通过，无跳过。按补测范围共 2,654。原 VSIX 与重建副本 217 条目内容一致，保留原包 |
| C 默认 `npm run check` | 宿主及脚本 601，桥接 2,487，前端脚本 6，上游 Vitest 4,375，VS 前端 35，合计 **7,504 通过，0 失败，29 跳过**。宿主、上游与 VS 前端类型检查、esbuild 和 Vite 构建通过 |
| 指定上游四文件 | 本页 C5 命令单独重跑 80 通过，含在上游桥接范围内 |
| 真实 SDK + 本地模拟服务 | Claude Agent SDK 0.3.182、0.3.311 分别 10 项通过，覆盖 compact、自定义命令、选区上下文、图片发送与 Read 返回，使用本地回环接口。未测真实登录、真实服务或配额 |
| 带 0.3.311 的桥接全套 | 2,497 通过，0 失败，27 跳过。替换默认桥接结果后共 7,514 通过。保留跳过的 17 项平台限定、9 项原生 Codex 可选场景和 1 项缺少 reasoning 样本。默认检查另跳过两组需显式指定 SDK 的集成测试 |

**复核命令**　全新副本先在根、ai-bridge、webview 安装依赖，执行 `node scripts/upstream/candidate/check-patches.mjs`、`npm run check:baseline` 和 `npm run package:preview`。最后一条包含完整检查及解包验证。额外的 SDK 补测仅在隔离的开发环境把 `CLAUDE_COMMAND_TEST_SDK_PATH`、`CLAUDE_IMAGE_TEST_SDK_PATH` 指向同一个独立安装的 sdk.mjs，再执行 `npm run test:bridge`。同名包已存在时打包命令拒绝覆盖，可用 `npm run package:preview -- ccgui-recheck.vsix`。

### 成品与回退

| 本地文件 | SHA-256 |
| --- | --- |
| `ccgui-phase-c-preview.vsix` | `0a255269532c70f1416dd490987c403bb6c40e75906bc1579d3743411dbdca66` |
| `ccgui-phase-b.vsix` | `be2602f62be977b829ce8d65efe1ddb3023770365e66d7ad4e6680dcff807f69` |
| `ccgui-repair.vsix` | `2c09edd28d1b51658abf2438e1e658b8031c7a6296cdf86d91a44bcc2eace7ef` |

C 包 4,984,559 字节，413 个 ZIP 条目。解包后解析 ESM 与 CSS 引用，检查本地图片、字体、内联 Worker、无 JCEF 域名，实际加载 smol-toml、yaml 和 sql.js WASM 执行 SQL。独立目录启动 daemon，收到 ready 与对应 heartbeat。解包运行 22 项测试，包含模拟 VS Code 注册三页、真实子进程、合成 SDK、权限文件、停止、崩溃、插入和原生历史夹具。

VS Code 1.147.0 arm64 的命令行安装新旧能力两套隔离环境成功。安装目录中 410 个文件与包内一致，另核对 package.json 只有 VS Code 添加的 `__metadata`。在安装目录的实际扩展入口，外部 Node 20.20.2 和 24.22.0 分别跑过相同的 22 项。额外在独立用户目录按 A → B → C → B → A 强制安装，逐次核对 `dist/extension.js` 与对应原包一致。三包 `unzip -t` 通过。以上均未操作真实 VS Code 界面。

**回退**　先停止所属会话、关闭预览窗口，保留合成失败现场。使用 `npm run try:sessions` 打开完整 B 或 `npm run try:repair` 打开完整 A。若缺包，先用 `npm run package:sessions` 或 `npm run package:repair` 从上列历史提交独立重建。替换已安装版本时关闭使用同一目录的所有窗口，在相同的隔离用户与扩展目录强制安装整包并复核。不要混搭目录、覆盖已有 VSIX 或整份回滚聊天和配置数据。

### 待人工确认与风险

- [自测指南](../verify-claude-preview.md)列出每步操作与预期。真实 VS Code 1.85 和当前稳定版的激活、主侧栏、辅助侧栏、编辑器、键盘与拖放、弹窗焦点、CSP、Worker 和资源渲染仍待人测。没有执行 CUA、Playwright 或其他 GUI 自动化。
- 未验证真实账号、外部供应商、实际计费、自动标题服务、真实工具执行和完整原生历史写回。模拟 CLI 只覆盖相应边界，`unconfirmed` 需要人工核对。Windows、Linux、WSL、SSH、容器、不同安装环境及远程 CI 未实测。
- Vite 主分块约 4.43 MB，gzip 约 1.33 MB，有体积告警。npm 报上游依赖弃用及安装脚本提示。未为消除告警额外升级。旧协议与多渠道服务仍留在宿主供回归，当前扩展只走预览入口。每个活跃绑定各有常驻进程，多页实际峰值内存仍需观察。
- 无真实界面签收，不将本候选标为 v0.7 对齐，不开始 D。
