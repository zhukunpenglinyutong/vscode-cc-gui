# 01 · A 让 0.2.x 可独立交付

范围已确认 · 未实施 · [阶段索引](../README.md#执行文档) · [下一阶段](02-sessions.md)

**做到这里就可以停下来发一个修复版。** 保留现有 VS Code 界面、十个运行时和桥接协议。修复类型检查、文件撤销与刷新、历史删除和供应商切换，提供可复跑的检查和可安装的 VSIX。是否发布、版本号、推送和市场操作单独决定。

本阶段允许改旧 UI 的状态、错误文案和回执。不要替换 `webview/` 或 `ai-bridge/`，不要引入 JetBrains 运行时、重做全局会话架构或批量升级依赖。后续协议建设不应成为本阶段交付的前提。

## 开工前

- [ ] 从仓库根目录记录 `git status --short --branch`、`git rev-parse HEAD`、`node --version` 和 `npm --version`。上次审计基于 `8fef3da`。如有新提交，先复核本页列出的风险和失败数。
- [ ] 把执行文档与审计脚本和产品变更分开提交。保留原有 0.2.0 VSIX 及其校验值以便比较。打包输出指定新文件名。
- [ ] 在独立副本准备合成工作区 P、Q 及临时用户目录。测试启动前覆盖 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR，移除继承的实际服务凭据。显式核对最终解析路径均在临时目录。未完成检查前不得做删除或改写实验。
- [ ] 每个修复先写能复现当前问题的失败测试，再修代码，测试与对应修复同一次提交。每次只暂存本单元文件或相关代码块。下列标题是建议，所有任务目前均未执行。

## A1 · 建立能够发现回归的检查入口

建议提交 `test: enforce extension type checks and include missing suites`

| 现有问题 | 改动位置 | 通过条件 |
| --- | --- | --- |
| 9 个 TS5097 | `tsconfig.json`、`package.json` | 使用独立 noEmit 类型检查并允许测试使用的 .ts 导入。保留 esbuild 打包与 Node 测试，禁止通过排除业务目录消除报错 |
| 3 个 TS2339 | `src/bridge/handlers/skillToggleCorrelation.ts` | 返回类型同时包含原结果与可选关联字段。成功、失败、空字段不覆盖原值，`skillToggleCorrelation.test.mts` 通过 |
| 2 个 TS2322 | `src/bridge.ts`、`src/bridge/services/SlashCommandService.ts`、`src/sessionTemplate.ts`、`src/bridge/types.ts` | 以实际 RuntimeProviderId 为准，检查命令和模板的生产者、消费者。Claude、Codex 正常，第三渠道不会错误套用 Claude 的模型或指令。暂不支持时明确提示且保持现有会话 |
| 测试遗漏 | 根 `test:ext`、`scripts/bridge-streaming-invariant.test.mjs`、`src/bridge/services/subagentSidechain.test.mts` | 让统一命令覆盖 `src/__tests__` 以外的服务测试及 `scripts` 下的测试，避免只跑子集。记录跳过原因，不用固定通过数判断成功 |

- [ ] 先记录当前失败。上次独立运行宿主类型检查有 14 个错误，但生产构建成功。修复后统一入口要求类型检查退出码 0。
- [ ] 在干净副本中运行以下命令。它们是现有仓库的直接调用方式。建议把它们封装为一个可在本地和 CI 使用的检查入口。前端预构建可能更新已跟踪的版本和变更记录，避免将无关生成物带进本提交。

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

本轮审计环境为 Node 24.22.0。这是开发检查基线，不改变用户外部 Node 的最低要求。A1 提交后即使暂缓 A2，也应能独立构建并运行旧版。

## A2 · 撤销只处理经过确认的 AI 改动

建议提交 `fix: preserve user edits during undo and refresh`

现有 `src/bridge/services/DiffService.ts` 在逆补丁不足时会尝试恢复整个文件到 HEAD，且创建类撤销依赖 `status=A`。`src/bridge/handlers/FileHandler.ts` 刷新时可能触发 revert。批量部分失败时还要检查 `webview/src/components/StatusPanel/StatusPanel.tsx` 是否误清全部条目。

- [ ] 在宿主确认目标位于允许的工作区内，解析真实路径并拒绝符号链接越界。先查编辑器脏状态、文档版本和当前内容，实际写入前再检查一次。
- [ ] 在内存按逆序验证每个操作。只有能唯一还原且整组验证通过才写回该文件，保留换行符、BOM 和无关改动。缺原文、匹配多处、只有统计数字或内容变化时保留文件并提供只读差异。移除自动整文件恢复 HEAD 的兜底。
- [ ] 撤销创建必须有宿主可信的创建记录，核对会话、工具、真实路径和内容。仅有前端状态、回收站失败或内容已改时不永久删除。当前拿不到凭证的渠道返回具体原因。
- [ ] 刷新脏文档不触发 revert。批量撤销按文件返回成功、冲突、失败明细，UI 只移除成功项。核对 `UndoFileHandler.ts` 和 `StatusPanel.test.tsx`，补宿主测试。

| 复现实验 | 应看到 |
| --- | --- |
| 提交后用户先改一段，AI 再改相邻段，随后撤销 | 仅 AI 段还原，用户未提交内容仍在 |
| 相同片段出现两处，或撤销前有未保存编辑 | 拒绝歧义写入，编辑器和磁盘不变，失败原因可见 |
| 用旧记录撤销已被用户编辑的新文件 | 不删除文件，提示检查 |
| 批量三项中两项可还原、一项冲突 | 成功两项，失败一项仍可查看和重试，不显示全部成功 |

## A3 · 依据真实回执删除历史

建议提交 `fix: scope history deletion and report per-session results`

当前 `webview/src/hooks/useSessionManagement.ts` 在发送裸 ID 或数组后直接移除记录，有时立即打断当前会话。旧 `HistoryService.deleteHistorySessions` 收到新版对象会返回删除 0 条却标为成功。两端要在本次提交一起修。

- [ ] 检查 `src/bridge/handlers/HistoryHandler.ts`、`src/bridge.ts`、`src/bridge/services/HistoryService.ts` 和 `src/panel.ts`。兼容删除入口的裸 ID、数组以及带 provider、requestId 的对象。拒绝空、格式错误和归属不明的请求，不能转为空成功。
- [ ] 用宿主可验证的列表来源、工作区、渠道、原生会话 ID 精确定位。删除操作禁止正文包含匹配、跨项目遍历删除和跨渠道尝试。已被占用、归属不唯一或写入状态不明的会话保持只读。先用当前请求和运行状态判断，跨页统一归属机制留给 B。
- [ ] 用本次请求号与发起页面关联回执，逐条报告结果，保留单条和批量旧入口。旧输入若不能可靠确定归属则拒绝并引导刷新。不要在旧前端和新版回调中分别执行一次删除。
- [ ] 先在界面标记处理中，收到对应成功回执后才移除该项、修正计数并清理关联的收藏或标题。失败、超时、重复回执及切换后迟到的结果不能清空当前对话。超时先刷新确认，禁止自动重发删除。
- [ ] 扩充 `src/__tests__/historyEntrypoint.test.mts` 和 `webview/src/hooks/useSessionManagement.test.ts`。新增服务层夹具，直接记录实际选中的目标及回执，不只测字符串解析。

**必测样本**。在 P、Q 各放一个同 ID 会话，第三条会话正文引用该 ID。删除 P 的目标后，Q 与第三条内容应逐字节相同。批量请求加入一个忙碌目标和一个不存在目标，确认仅成功项消失。再交换两个请求的返回顺序，验证当前页不跳转。

## A4 · 配置写入失败时保持旧状态

建议提交 `fix: commit provider switches only after validated writes`

- [ ] 从 `src/bridge/handlers/ProviderHandler.ts` 跟踪 Claude、Codex、切回 CLI 登录三条路径，核对 `ProviderStore.ts`、`CodexSettingsStore.ts`、`claudeSettingsSync.ts`、`codemossJsonStore.ts` 和 `bridge.ts` 的磁盘同步。区分文件不存在、损坏、不可读三种情况。
- [ ] 写前校验 JSON 和 TOML，读取最新版本。只合并目标供应商有权修改的字段，保留 MCP、Skills、未知字段和手工设置。空供应商片段不能清空全局文件。若无法可靠解析，停止并提示用户。
- [ ] 对目标文件记录原始内容、原先是否存在及权限。先准备同目录临时文件，再逐个确认版本并替换。全部成功后才提交激活 ID、刷新模型和广播成功。多文件没有天然原子性，必须测试补偿路径。
- [ ] 中途失败只恢复仍与本次写入一致的文件。发现外部编辑就保留新内容并报告冲突。错误不泄漏密钥，敏感临时文件及时清理。G 再处理按会话绑定、备份导入和 Hooks。

| 临时 HOME 实验 | 应看到 |
| --- | --- |
| 非法 auth、破损 config.json、空 TOML | 原配置未被空值覆盖，不出现虚假激活 |
| 让第二个目标替换失败 | 首份文件恢复，激活 ID 和 UI 与旧值一致 |
| 写入间插入另一 IDE 的修改 | 保留外部写入，明确报告冲突，不用旧快照覆盖 |
| 切换供应商再回 CLI 登录 | 旧路由不残留，手工配置与第三方字段仍在 |

扩充 `src/__tests__/CodexSettingsStore.test.mts`、`ProviderStore.test.mts`、`claudeSettingsSync.test.mts`。至少有一个测试经过 Handler 验证错误回执和界面激活顺序。

## A5 · 形成可安装的修复候选

建议提交 `ci: verify the extension and inspect packaged VSIX contents`

- [ ] 在 CI 运行 A1 完整检查。构建失败、类型错误或测试失败时停止产出候选。固定工具版本，打包任务不需要市场发布凭据。核对 `.vscodeignore`，排除测试、脚本和开发目录。
- [ ] 在干净副本按仓库 README 的方式打包并显式指定新的输出路径。解包确认扩展入口、前端入口和资产、桥接进程入口、sql.js 及 WASM 都在，不能依赖开发目录里的 node_modules。
- [ ] 使用隔离的 VS Code 用户目录、扩展目录、工作区和 CLI 配置，验证干净安装、从 0.2.0 升级、切回旧包。至少检查激活、两个侧栏、编辑器页、选区、模板、聊天、审批、停止、历史、撤销、供应商切换、SCM 和 Quick Fix。未实际运行的平台与账号场景写明待验。
- [ ] 记录本版的可见行为变化、保守拒绝情况、测试结果、VSIX 校验值和回退验证。A 到这里结束，不更新“已对齐 v0.7”的标识。

以下是 macOS 下的打包复核示例，从已通过检查的独立副本运行。先将 VSCE 固定在开发依赖，使用安装好的版本。检查压缩包清单后还需要实际安装验收。

```sh
out="$(mktemp -d)"
./node_modules/.bin/vsce package --out "$out/ccgui-repair.vsix"
unzip -l "$out/ccgui-repair.vsix"
shasum -a 256 "$out/ccgui-repair.vsix"
```

## 何时停止与怎样回退

出现丢失用户内容、错删、失败仍报成功、配置不一致或旧项目无法启动时，停止交付。针对失败单元退回前一个已验证提交的候选包，保持危险操作关闭。若问题涉及持久文件，先确认当前版本和用户后续修改，不能把回退代码等同于恢复数据。

**第一次开工只做 A1**。类型检查归零、完整测试入口可用、旧构建通过后先交付差异摘要。A2–A5 可分别复核和提交。

| 执行记录 | 待填写 |
| --- | --- |
| 起点 SHA、环境、负责人 | — |
| A1 / A2 / A3 / A4 / A5 提交 | — |
| 自动检查、手工验收、跳过原因 | — |
| 候选包、校验值、升级与回退结果 | — |
| 未决项与下一步 | — |
