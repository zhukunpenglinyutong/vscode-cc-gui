# 01 · A 让 0.2.x 可独立交付

本地候选已生成 · [手工验收待确认](../verify-baseline.md) · [阶段索引](../README.md#执行文档) · [下一阶段](02-sessions.md)

**做到这里就可以停下来发一个修复版。** 保留现有 VS Code 界面、十个运行时和桥接协议。修复类型检查、文件撤销与刷新、历史删除和供应商切换，提供可复跑的检查和可安装的 VSIX。是否发布、版本号、推送和市场操作单独决定。

本阶段允许改旧 UI 的状态、错误文案和回执。不要替换 `webview/` 或 `ai-bridge/`，不要引入 JetBrains 运行时、重做全局会话架构或批量升级依赖。后续协议建设不应成为本阶段交付的前提。

## 开工前

- [x] 从仓库根目录记录 `git status --short --branch`、`git rev-parse HEAD`、`node --version` 和 `npm --version`。上次审计基于 `8fef3da`。如有新提交，先复核本页列出的风险和失败数。
- [x] 把执行文档与审计脚本和产品变更分开提交。保留原有 0.2.0 VSIX 及其校验值以便比较。打包输出指定新文件名。
- [x] 在独立副本准备合成工作区 P、Q 及临时用户目录。测试启动前覆盖 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR，移除继承的实际服务凭据。显式核对最终解析路径均在临时目录。未完成检查前不得做删除或改写实验。
- [x] 每个修复先写能复现当前问题的失败测试，再修代码，测试与对应修复同一次提交。每次只暂存本单元文件或相关代码块。本次按用户确认覆盖 A1–A5。

## A1 · 建立能够发现回归的检查入口

建议提交 `test: enforce extension type checks and include missing suites`

| 现有问题 | 改动位置 | 通过条件 |
| --- | --- | --- |
| 9 个 TS5097 | `tsconfig.json`、`package.json` | 使用独立 noEmit 类型检查并允许测试使用的 .ts 导入。保留 esbuild 打包与 Node 测试，禁止通过排除业务目录消除报错 |
| 3 个 TS2339 | `src/bridge/handlers/skillToggleCorrelation.ts` | 返回类型同时包含原结果与可选关联字段。成功、失败、空字段不覆盖原值，`skillToggleCorrelation.test.mts` 通过 |
| 2 个 TS2322 | `src/bridge.ts`、`src/bridge/services/SlashCommandService.ts`、`src/sessionTemplate.ts`、`src/bridge/types.ts` | 以实际 RuntimeProviderId 为准，检查命令和模板的生产者、消费者。Claude、Codex 正常，第三渠道不会错误套用 Claude 的模型或指令。暂不支持时明确提示且保持现有会话 |
| 测试遗漏 | 根 `test:ext`、`scripts/bridge-streaming-invariant.test.mjs`、`src/bridge/services/subagentSidechain.test.mts` | 让统一命令覆盖 `src/__tests__` 以外的服务测试及 `scripts` 下的测试，避免只跑子集。记录跳过原因，不用固定通过数判断成功 |

- [x] 先记录当前失败。上次独立运行宿主类型检查有 14 个错误，但生产构建成功。修复后统一入口要求类型检查退出码 0。
- [x] 在干净副本中运行以下命令。它们是现有仓库的直接调用方式。建议把它们封装为一个可在本地和 CI 使用的检查入口。前端预构建可能更新已跟踪的版本和变更记录，避免将无关生成物带进本提交。

```sh
npm ci
npm --prefix ai-bridge ci
npm --prefix webview ci
npm --prefix webview run prebuild
./node_modules/.bin/tsc --noEmit --pretty false
node --experimental-strip-types --test "src/**/*.test.mts" "scripts/**/*.test.mjs"
node --experimental-sqlite --test "ai-bridge/**/*.test.js" "ai-bridge/**/*.test.mjs"
npm --prefix webview test
npm run build
```

本轮审计环境为 Node 24.22.0。这是开发检查基线，不改变用户外部 Node 的最低要求。安装三套依赖后，运行 `npm run check` 即可执行上述检查和构建。

## A2 · 撤销只处理经过确认的 AI 改动

建议提交 `fix: preserve user edits during undo and refresh`

修复前 `src/bridge/services/DiffService.ts` 在逆补丁不足时会尝试恢复整个文件到 HEAD，且创建类撤销依赖 `status=A`。`src/bridge/handlers/FileHandler.ts` 刷新时可能触发 revert。批量部分失败时还要检查 `webview/src/components/StatusPanel/StatusPanel.tsx` 是否误清全部条目。

- [x] 在宿主确认目标位于允许的工作区内，解析真实路径并拒绝符号链接越界。先查编辑器脏状态、文档版本和当前内容，实际写入前再检查一次。
- [x] 在内存按逆序验证每个操作。只有能唯一还原且整组验证通过才写回该文件，保留换行符、BOM 和无关改动。缺原文、匹配多处、只有统计数字或内容变化时保留文件并提供只读差异。移除自动整文件恢复 HEAD 的兜底。
- [x] 撤销创建必须有宿主可信的创建记录，核对会话、工具、真实路径和内容。仅有前端状态、回收站失败或内容已改时不永久删除。当前拿不到凭证的渠道返回具体原因。
- [x] 刷新脏文档不触发 revert。批量撤销按文件返回成功、冲突、失败明细，UI 只移除成功项。核对 `UndoFileHandler.ts` 和 `StatusPanel.test.tsx`，补宿主测试。

| 复现实验 | 应看到 |
| --- | --- |
| 提交后用户先改一段，AI 再改相邻段，随后撤销 | 仅 AI 段还原，用户未提交内容仍在 |
| 相同片段出现两处，或撤销前有未保存编辑 | 拒绝歧义写入，编辑器和磁盘不变，失败原因可见 |
| 用旧记录撤销已被用户编辑的新文件 | 不删除文件，提示检查 |
| 批量三项中两项可还原、一项冲突 | 成功两项，失败一项仍可查看和重试，不显示全部成功 |

## A3 · 依据真实回执删除历史

建议提交 `fix: scope history deletion and report per-session results`

修复前 `webview/src/hooks/useSessionManagement.ts` 在发送裸 ID 或数组后直接移除记录，有时立即打断当前会话。旧 `HistoryService.deleteHistorySessions` 收到新版对象会返回删除 0 条却标为成功。两端要在本次提交一起修。

- [x] 检查 `src/bridge/handlers/HistoryHandler.ts`、`src/bridge.ts`、`src/bridge/services/HistoryService.ts` 和 `src/panel.ts`。兼容删除入口的裸 ID、数组以及带 provider、requestId 的对象。拒绝空、格式错误和归属不明的请求，不能转为空成功。
- [x] 用宿主可验证的列表来源、工作区、渠道、原生会话 ID 精确定位。删除操作禁止正文包含匹配、跨项目遍历删除和跨渠道尝试。已被占用、归属不唯一或写入状态不明的会话保持只读。先用当前请求和运行状态判断，跨页统一归属机制留给 B。
- [x] 用本次请求号与发起页面关联回执，逐条报告结果，保留单条和批量旧入口。旧输入若不能可靠确定归属则拒绝并引导刷新。不要在旧前端和新版回调中分别执行一次删除。
- [x] 先在界面标记处理中，收到对应成功回执后才移除该项、修正计数并清理关联的收藏或标题。失败、超时、重复回执及切换后迟到的结果不能清空当前对话。超时先刷新确认，禁止自动重发删除。
- [x] 扩充 `src/__tests__/historyEntrypoint.test.mts` 和 `webview/src/hooks/useSessionManagement.test.ts`。新增服务层夹具，直接记录实际选中的目标及回执，不只测字符串解析。

**必测样本**。在 P、Q 各放一个同 ID 会话，第三条会话正文引用该 ID。删除 P 的目标后，Q 与第三条内容应逐字节相同。批量请求加入一个忙碌目标和一个不存在目标，确认仅成功项消失。再交换两个请求的返回顺序，验证当前页不跳转。

## A4 · 配置写入失败时保持旧状态

建议提交 `fix: commit provider switches only after validated writes`

- [x] 从 `src/bridge/handlers/ProviderHandler.ts` 跟踪 Claude、Codex、切回 CLI 登录三条路径，核对 `ProviderStore.ts`、`CodexSettingsStore.ts`、`claudeSettingsSync.ts`、`codemossJsonStore.ts` 和 `bridge.ts` 的磁盘同步。区分文件不存在、损坏、不可读三种情况。
- [x] 写前校验 JSON 和 TOML，读取最新版本。只合并目标供应商有权修改的字段，保留 MCP、Skills、未知字段和手工设置。空供应商片段不能清空全局文件。若无法可靠解析，停止并提示用户。
- [x] 对目标文件记录原始内容、原先是否存在及权限。先准备同目录临时文件，再逐个确认版本并替换。全部成功后才提交激活 ID、刷新模型和广播成功。多文件没有天然原子性，必须测试补偿路径。
- [x] 中途失败只恢复仍与本次写入一致的文件。发现外部编辑就保留新内容并报告冲突。错误不泄漏密钥，敏感临时文件及时清理。G 再处理按会话绑定、备份导入和 Hooks。

| 临时 HOME 实验 | 应看到 |
| --- | --- |
| 非法 auth、破损 config.json、空 TOML | 原配置未被空值覆盖，不出现虚假激活 |
| 让第二个目标替换失败 | 首份文件恢复，激活 ID 和 UI 与旧值一致 |
| 写入间插入另一 IDE 的修改 | 保留外部写入，明确报告冲突，不用旧快照覆盖 |
| 切换供应商再回 CLI 登录 | 旧路由不残留，手工配置与第三方字段仍在 |

扩充 `src/__tests__/CodexSettingsStore.test.mts`、`ProviderStore.test.mts`、`claudeSettingsSync.test.mts`。至少有一个测试经过 Handler 验证错误回执和界面激活顺序。

## A5 · 形成可安装的修复候选

建议提交 `ci: verify the extension and inspect packaged VSIX contents`

- [x] 已配置 CI 运行 A1 完整检查，远端运行待验。构建失败、类型错误或测试失败时停止产出候选。固定工具版本，打包任务不需要市场发布凭据。核对 `.vscodeignore`，排除测试、脚本和开发目录。
- [x] 在干净副本按仓库 README 的方式打包并显式指定新的输出路径。解包确认扩展入口、前端入口和资产、桥接进程入口、sql.js 及 WASM 都在，不能依赖开发目录里的 node_modules。
- [x] 在隔离的 VS Code 用户目录、扩展目录、工作区和 CLI 配置中，验证干净安装、从 0.2.0 覆盖安装、切回旧包。下方分列 VS Code 命令、模拟交互及尚待手工验证的范围。
- [ ] 手工验收两个侧栏、编辑器页、选区、模板、聊天、审批、停止、历史、撤销、供应商切换、SCM 和 Quick Fix 的界面效果及真实账号流程。
- [x] 记录本版的可见行为变化、保守拒绝情况、测试结果、VSIX 校验值和回退验证。A 到这里结束，不更新“已对齐 v0.7”的标识。

以下命令从安装过三套依赖的干净副本运行。打包脚本使用锁定的 VSCE，将包内 README 中的赞助商 SVG 换为可点击的名称，保留仓库中的图标。

```sh
npm run package:repair
unzip -l ccgui-repair.vsix
shasum -a 256 ccgui-repair.vsix
```

## 何时停止与怎样回退

出现丢失用户内容、错删、失败仍报成功、配置不一致或旧项目无法启动时，停止交付。针对失败单元退回前一个已验证提交的候选包，保持危险操作关闭。若问题涉及持久文件，先确认当前版本和用户后续修改，不能把回退代码等同于恢复数据。

## 执行记录

本次按确认的整体范围完成 A1–A5，停在本地修复候选。保留 0.2.0 版本号，未推送、未发布、未进入 B。手工步骤见[自测指南](../verify-baseline.md)。

| 项目 | 记录 |
| --- | --- |
| 起点与环境 | `feature/0.2.1`，`8fef3dabdb745bebd2e9f7c582faea89b8507cc7`，起初仅有未跟踪的 `scripts/upstream/`。macOS 27.0.1 arm64，VS Code 1.147，Node 24.22.0，npm 11.19.1。Codex 本地执行，项目负责人手工验收 |
| 准备工作 | 执行文档与审计工具 `aca5743`，审查与规范 `85ede08`。合成 P、Q 工作区，覆盖临时用户目录和 CLI 配置，在无继承凭据的进程内核对实际路径 |
| A1 | `2d4508d`。原宿主 14 个类型错误，修后为 0。统一入口覆盖脚本、宿主服务、桥接、前端测试类型和生产构建。模板只支持 Claude、Codex。其他渠道保留当前会话 |
| A2 | `390c64d`。宿主的 FileUndoService 按会话和工具回执验证路径、前后内容、脏状态和版本。无法证实时保留文件并提供只读差异。批量仅清除成功项，同路径再编辑仍可见。创建类要求可信新建记录，远程环境拒绝回收，本地请求使用回收站，失败不重试永久删除 |
| A3 | `ffbc61e`。HistoryDeletion 只对发起页的列表快照验证原生日志，历史界面按请求号处理结果。支持已核实的 Claude、Codex 和 OMP 文件。目录型、远端、纯缓存或状态不明的记录保留。旧共享标题、收藏和有歧义的缓存保留，新记录按项目和渠道隔离 |
| A4 | `f75a7c8`、`ede824e`。ProviderStore 校验并合并，配置文件逐个复核、激活项最后落盘。冲突时只恢复可确认归属的文件。共享配置以 `ccguiLocalPreferences` 记录当前供应商 ID 和跳过的手工偏好字段名。常规 TOML 表可合并，供应商点式或嵌套表、手工认证与路由冲突时保留原件并报错。调试和错误路径用假密钥复核 |
| A5 | `92d3d88`、`c8607c2`。锁定 VSCE 4.1.1，CI 失败即停止。自测命令为独立的 macOS 测试配置启用内存凭据存储。最终候选从 `ede824e` 的干净归档构建 |

### 验证证据

- 宿主与脚本覆盖原有失败、跨项目同 ID、正文引用、忙碌与缺失、旧缓存键碰撞、部分撤销、同路径再编辑、脏文档与回收失败。配置用例包含第二次替换失败、外部写入、激活文件首次回读失败、同值偏好往返和错误回执。前端覆盖超时、重复和乱序。
- 外部 CLI 或其他编辑器未参与文件加锁。两个操作间仍可能发生外部修改。无法确认所有权时会报告冲突，需要核对磁盘实际内容。回退扩展不会撤销业务数据的修改。

### 本地候选与验收范围

- 在干净副本依次执行三次 `npm ci` 和 `npm run package:repair`。宿主类型检查、前端生产和测试类型检查、构建均通过。宿主与脚本 470 项、桥接 738 项、前端 1,298 项通过，共 2,506 项通过，0 失败。桥接另有 1 项真实 Claude SDK 图片测试因隔离环境未提供 `CLAUDE_IMAGE_TEST_SDK_PATH` 跳过。Node 模块类型提示、Vite 大分块警告及 VSCE 间接依赖弃用提示仍在。
- 生成 `ccgui-repair.vsix`，4,118,492 字节。解包核对 217 项，含宿主、前端入口及资源、daemon、sql.js 和 WASM。脱离开发依赖实际执行 SQLite 查询和桥接心跳。原始 VSIX 保持原样。两份包均按仓库惯例留在本地，未加入 Git。
- VS Code 通过临时测试扩展调用已安装版本。新建配置安装候选、保留独立用户数据从旧包以 `--force` 覆盖安装、切回旧包均通过。两包版本号相同，逐次核对安装后的 `dist/extension.js` 与对应包一致。实测激活、13 个命令注册、两个侧栏的聚焦命令、选区发送、带诊断的 Quick Fix、干净仓库的 SCM 命令、空模板入口和编辑器 Webview 打开。最终复测启用内存凭据存储并禁用与测试无关的登录和 Copilot 扩展，未改系统钥匙串。
- 自动化通过真实宿主和 Webview 代码、合成项目及模拟边界核对了模板保存与恢复、聊天流、审批和停止、历史、撤销与供应商切换。实际点击、侧栏呈现、真实账号生成和图片、多平台及远端 CI 仍待验。早期试装和原版回退时 VS Code 曾提示 Webview 的 CSP，最终候选两次安装的扩展宿主日志未再出现该提示。
- 旧版本没有记录的手工同值偏好无法追溯。配置写入失败后若提示无法安全恢复，请逐个核对当前文件。下一步由项目负责人按[自测指南](../verify-baseline.md)验收，确认前停在 A。

| 文件 | SHA-256 |
| --- | --- |
| `ccgui-repair.vsix` | `92a71c4e0dc5c815e017269e73b8338e0161437f4822ac742f16448b1123c497` |
| `vscode-cc-gui-0.2.0.vsix` | `b38076d2444dcb4bd0c7fa8dbe735b6a498db91d30c18019bbb7b293707ac6c4` |
