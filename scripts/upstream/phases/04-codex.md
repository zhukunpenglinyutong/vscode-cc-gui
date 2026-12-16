# 04 · D 接入 Codex 原生 CLI 和线程管理

2026-12-17 · D1–D6 已完成开发，待人工验收 · [隔离手测](../verify-codex.md) · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**交付目标**　在预览版中只安装 Codex CLI 就能聊天、处理审批、查看差异、停止并恢复原线程。两个面板同开一条线程时，只有持有该线程写入权的面板能发送。预计 10–16 人日。

## 开工条件与分工

- [x] B 已能按面板和会话代次投递消息、拒绝过期回执。C 已在独立预览 VSIX 中接入固定的 v0.7 源码，Claude 双页回归通过。
- [x] 准备临时 HOME、独立 CODEX_HOME、两个工作区副本和阻塞式、异步式两套 CLI 样本。记录每套样本解析出的 CLI 路径与版本，移除继承的 API 凭据。
- [x] 对照消息清单 D 的 24 项。D 提供原生数据、请求结果和控制动作。E 负责通用历史分页、跨页定位和聊天展示。G 负责会话供应商和备份。

## 实施单元

每个提交配套失败用例和修复。开发中只开放通过验证的能力，宿主新增的路由与测试建议放在 `src/bridge/`、`src/__tests__/`。

- [x] **D1** `feat(codex): resolve the native CLI without the legacy SDK`
  从 `src/bridge/handlers/DependencyHandler.ts`、`src/codexCliIntegrity.ts` 和设置向导检查所有旧 SDK 门槛。复用上游 `ai-bridge/services/codex/codex-cli-resolver.js` 的 CLI 解析，保留旧安装目录里可用的 CLI。缺失、版本过旧、进程启动失败要给出不同提示。Claude SDK 检查保持原样。
- [x] **D2** `feat(codex): bind persistent threads to their session owners`
  在 `src/bridge.ts` 当前进程入口接预连接、发送、停止与释放。用宿主保存的 channelId、sessionEpoch、runtimeGeneration 校验 `codex_event`，再按线程、轮次和条目投递。建议增加线程归属表。断线后的旧事件作废，发送结果不明时保留草稿，避免自动重发。
- [x] **D3** `feat(codex): route questions and approvals across reloads`
  对照上游 `CodexInteractionHandler.java` 和 `CodexInteractionRegistry.java`。按 interactionKey 保存待答项，校验 dialogToken 和 deliverySequence。答复与 `codex.abortTurn` 绕开发送队列。恢复仍有效的问题、拒绝旧页面答复，分别验证同步阻塞和异步问答。
- [x] **D4** `feat(codex): enforce effective modes and review workspace changes`
  分开处理协作模式、审批预设和沙箱。设置被拒绝时明确提示，暂停依赖新权限的操作。接入执行计划、审查、压缩及工作区 Diff，审批前显示本次拟改内容，撤销复用 A 的文件保护。每个动作都有成功、失败或已取消的结束状态。
- [x] **D5** `feat(codex): expose native catalogs and quota`
  对接上游 `webview/src/hooks/useCodexNativeCatalog.ts`。按实际能力开放 Ultra，隔离单个损坏技能。MCP 原生查询与重载走 `codex.getMcpStatus` 和 `codex.reloadMcp`，写入走宿主配置保护。切账号或供应商时清掉旧额度，明确无额度数据的状态。
- [x] **D6** `feat(codex): provide scoped native history reads`
  在 `src/bridge/services/HistoryService.ts` 接线程列表、分页、计数、读取、归档和子代理状态。空中间页仍有游标时允许继续。向 E 提供含请求号、线程、游标、行数据和失败原因的样例，区分无结果、忙碌与读取失败。历史中的命令仅展示。

## 验收与回退

建议新增宿主级契约测试。用上游 `ai-bridge/services/codex/testing/codex-stdio-peer.js` 模拟进程，分别注入重复答复、旧代次事件、活动线程释放失败和断线后迟到的完成通知。每组都检查宿主只处理一次有效结果、未关闭新一轮的停止按钮、没有把回复转发到当前焦点页。保留脱敏顺序记录供后续回归。

在 C 的预览源码根目录先运行上游离线用例。

```sh
node --test ai-bridge/services/codex/codex-cli-only.test.js ai-bridge/services/codex/codex-native-history.test.js ai-bridge/daemon.cancellation.test.mjs
```

再按上游 `docs/testing/codex-cli-compatibility.md` 用 0.146.0 和 0.163.0 分别验证真实 CLI，开启 `CODEX_CLI_REQUIRE_REAL=1`。记录能力差异，旧版缺少异步问答时仍验阻塞问答。预览包中逐项复测。

| 操作 | 通过条件 |
| --- | --- |
| 纯 CLI 新装和旧版升级，各发一轮，关闭后恢复 | 无强制 SDK 安装，原线程可续聊，已有配置未被改写 |
| 两页打开同一线程，第一页面等待审批时在第二页面发送 | 第二页明确提示占用。第一页重载后仍可答复一次，旧回执无效 |
| 建议模式请求改文件，拒绝一次，再批准一次 | 拒绝时文件不变。批准只应用确认的差异，工作区其他改动保留 |
| 执行计划、审查、压缩，模拟中途断线再恢复 | 没有重复提交或悬挂状态。另一页 Claude 持续输出 |
| 加载含一个坏技能的目录，再切换模型并刷新 MCP | 其他技能仍可选，模型档位来自新目录。MCP 重载失败可重试，旧额度不残留 |
| 翻过只有其他项目线程的一页，读取归档和子代理 | 能继续找本项目线程。归档只读，子代理读取失败不覆盖已有结果 |

若出现串线程、越权写入或重复提交，关闭预览 Codex 入口，停止接收新请求，按归属结束任务并释放线程。重新安装 C 的预览包，保留原生历史和配置。重新验收 Claude 双页场景。

## 执行记录

**状态**　分支 `feature/0.2.1`，起点 `1b46f08744d1e60102aabe4c8cb0c678db341e44`。D 的打包源码止于 `e6d955e`，随后 `122c336` 只调整 Node 20 测试夹具。正式版本仍为 0.2.0，只开放 Claude 与 Codex。所有提交仅在本地。阶段 E 尚未启动。

**技术方案**　固定读取上游 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。沿 Java 的 CodexSDKBridge、CodexInteractionHandler、CodexInteractionRegistry 追踪到常驻服务、原生 RPC 与页面回执。沿用 B 的 ChatSessions、PageChannel 与 DaemonPool，保留 C 的 ClaudeStream 和独立回调序号。在 VS 宿主按绑定保存 CodexRuntime、交互注册、权限、目录和原生历史。上游继续负责 app-server、原生技能、历史解析、CLI 能力差异与控制队列。VS 专用配置和文件操作复用 A 的数据保护。详细边界见 [24 项协议](../v0.7-events.md#d-预览协议实测范围)和[补丁登记](../candidate/README.md#d-的补丁复核)。

### 提交、失败保护与回归

下表最后一列是移除对应实现会破坏的生产入口测试，测试文件位于 `scripts/`，组件与 Hook 验证在 `vscode-webview/`。

| 单元与本地提交 | 规则归属及失败时不变的数据 | 回归依据 |
| --- | --- | --- |
| D1 `4cafabe` | codexCliIntegrity 调用同一 CLI resolver。仅有原生 CLI 即可启动，兼容旧依赖目录。缺失、低于 0.146.0、无法启动分别提示。Claude SDK 判定及已有配置不变 | codex-cli-d、setupWizardHelpers |
| D2 `2053eae` | CodexRuntime 掌握线程写者、sessionEpoch、runtimeGeneration 和操作归属。CodexTranscript 按项替换累计快照。未受理保留草稿，旧回包不能结束新轮或影响另一页 | codex-runtime-d、codex、chat |
| D3 `6a508b6` | CodexInteractions 核验 interactionKey、dialogToken、投递序号、期限和原生问题。阻塞答复与停止直达 daemon。异步晚答仅产生一次后续项，跨页、过期和重复无效 | codex-interactions-d、chat、useCodexQuestionResponses |
| D4 `26e03d5` | CodexModes 区分排队与生效。CodexEdits 只给有完整证据的当前会话原位更新授予撤销权。预览变更即撤回旧批准，脏文件、越界和冲突不改原件 | codex-modes-d、codex-modes-integration-d、codexModes |
| D5 `35de473` | CodexCatalog 按页面和账号维护能力。CodexMcpConfig 仅合并已授权目标，版本冲突、确认超时及非法 TOML 不覆盖配置。额度只取当前 CLI 登录 | codex-catalog-d、codex-catalog-integration-d、codexCatalog |
| D6 `6ef19d2` | HistoryService 调用 CodexHistory、CodexSubagents。校验项目、原生 ID、游标与父子关系。归档只读，读取失败保留既有会话及子代理结果，历史命令只展示 | codex-history-d、codexHistory、native-history-real |
| 补充 `ced196e`、`b29a7be` | 进程退出复位页面，重载间隙未确认的审批补投，子线程需已验证祖先链与相应轮次。修复嵌套 MCP 元数据、释放后旧 Ultra、输入框 $ 触发、引用和选区丢失。页面只接收必要控制字段 | 三种操作断线与 Claude 并行、子线程、原生输入、重连、$ 光标输入、私密字段过滤用例 |
| 验证 `c07286d`、`e6d955e`、`122c336` | 独立命名、包内模块检查、真实 CLI 回环与开发用离线启动器。Node 20 首次安装目录运行时两项测试因夹具使用 Promise.withResolvers 失败，改用可控 Promise 并保留乱序、取消断言后复跑通过 | preview-launch、vsix、native-chat-real、双 Node 安装目录复验 |

### 实际执行范围

在独立临时根内用空环境启动。HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR、临时文件和渠道目录均指向测试副本。每次扩展入口验证另建 T/P 和 T/Q，仅放合成配置、历史和文件。测试启动前核对真实路径，移除继承的服务凭据。真实 CLI 聊天使用本机回环 Responses 服务，显式选中 CLI，无真实账号、真实配置、真实历史或计费请求。工具链为 macOS arm64、Node 24.22.0、npm 11.19.1。

| 检查 | 结果与跳过说明 |
| --- | --- |
| D 指定三个离线文件 | 25 通过，0 跳过。D 专项 `node --test scripts/codex-*d.test.mjs` 49 通过 |
| `npm run check:baseline` | 退出 0。B 宿主和脚本 544、桥接 748、前端 1,353 通过。未指定 SDK 的 1 项图片集成跳过 |
| 从 Git 导出 D，三处 npm ci，`npm run package:codex` | 退出 0。宿主 tsc、测试类型、前端 tsc、VS 适配 tsc、宿主与 Webview 生产构建通过。宿主及脚本 651、桥接 2,487、前端脚本 6、上游 Vitest 4,375、VS 适配 50，共 7,569 通过，0 失败 |
| 默认桥接 29 项跳过 | 平台限定 17、捕获记录缺少 reasoning 样本 1、需要显式 CLI 的 Codex 9、需要显式 SDK 的 Claude 2。后两组另跑。各矩阵有重复覆盖，不能把结果直接相加 |
| Codex 0.146.0 | 481 项中 475 通过，6 跳过。1 项 Windows 路径大小写，5 项旧版不提供的异步问答。真实工具目录断言及阻塞问答通过 |
| Codex 0.163.0 | 481 项中 480 通过，1 项 Windows 路径大小写跳过。阻塞问答、异步引导、晚答、多问题、关闭及取消通过 |
| 真实 CLI + VS 宿主 | 每版在源码与解包后各 2 项通过。原生计划问答、回复、释放后冷恢复，确认没有多余模型请求。原生历史检查跨项目、归档、计数与原文件不变 |
| Claude SDK | 单独安装 0.3.182、0.3.311，分别执行 commands 和 images 回环集成各 10 项通过。Claude 双页、队列及插入仍在完整检查与成品验证中 |
| 补丁、解包及安装目录 | `check-patches.mjs` 对两个共享目录、样例与 76 个路径逐个回放通过。C 和 D 均通过 unzip 完整性检查。D 解包验证 413 个条目，ESM、CSS、图片、字体、内联 Worker、sql.js WASM、daemon 心跳通过。成品检查 9 组共 52 项通过，包含来源投影单测和实际扩展入口集成 |
| 无界面安装与回退 | VS Code 1.147.0 arm64，默认和 legacy 分别 install-only 成功。每个安装目录的 410 个原文件和扩展清单对比通过，package.json 单独核对仅新增 __metadata。外部 Node 20.20.2、24.22.0 分别复验 52 项均通过。第三个隔离目录 `--force` 安装 C → D → C，逐次核对 dist/extension.js、Webview index.js、daemon.js 与对应 VSIX 的 SHA-256，合成 config.toml 未改变 |

测试时 `R=/private/tmp/ccguiD.bHj9RVxq`，解析得到 `$R/0.146.0/node_modules/@openai/codex/bin/codex.js` 和 `$R/0.163.0/node_modules/@openai/codex/bin/codex.js`。临时路径仅作本次记录。复跑时先新建临时根并在空环境中创建 home、home/.codex、home/.claude、tmp、P、Q，设置并核验路径。用 `npm --prefix "$R/$v" install --ignore-scripts "@openai/codex@$v"` 分别安装两个版本及对应平台依赖，然后在仓库根使用下列命令。可在最后一项测试前指定 `CCGUI_PACKAGED` 为解包所得 extension 绝对路径。

```sh
set -e
for v in 0.146.0 0.163.0; do
  cli="$R/$v/node_modules/@openai/codex/bin/codex.js"
  node "$cli" --version
  export CODEX_CLI_REQUIRE_REAL=1 CODEX_CLI_TEST_VERSION="$v"
  export CODEX_CLI_TEST_COMMAND="$(node -p 'JSON.stringify([process.execPath,process.argv[1]])' "$cli")"
  node --test --test-concurrency=2 ai-bridge/services/codex/*.test.js ai-bridge/services/codex/*.test.mjs ai-bridge/utils/sdk-loader.test.js
  node --test scripts/test/native-history-real.mjs scripts/test/native-chat-real.mjs
done
```

### 候选包与待验边界

- 根目录 `ccgui-phase-d-preview.vsix`，5,007,574 字节，SHA-256 为 `e6a0fe4028a2a9ca7c154c66baa3f57e20e92ad687f2a37f88ec2f3b018dba80`。打包命令为 `npm run package:codex`。文件已存在时拒绝覆盖，可指定新文件名。
- 根目录 `ccgui-phase-c-preview.vsix` 从 C 最终提交的独立副本重建，SHA-256 为 `3784f17e66d69158f99e7a4313e5ee88dbc68bdc1737bf5ff9bb83edcb6934c2`。使用 `npm run try:preview` 独立回退，保留原生配置和历史。
- [合成回执样例](../../test/codex-history-samples.json)含空中间页、游标、行数据、忙碌与失败。D 一次恢复整条会话最多 100 页、25 秒，超限保留旧会话。归档提供原生只读读取。创建、移动、删除、历史记录及无完整前后证据的文件不提供直接撤销。复杂 MCP 配置保护性拒绝整表编辑。
- [18 步人工验收](../verify-codex.md)仍待用户操作。未进行任何真实界面自动化，未实测 1.85、Windows、Linux、真实账号额度或外部 MCP 服务。D 验收前不进入 E，不改已验收和已发布标记。
