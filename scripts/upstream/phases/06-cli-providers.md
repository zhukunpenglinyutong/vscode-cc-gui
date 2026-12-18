# 06 · F 恢复八个 CLI 渠道并接入 Antigravity

开发完成 · 待人工验收 · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**阶段目标**　升级后，原有用户仍能在自己的渠道继续工作。先让八个旧渠道逐个通过验收，再开放 Antigravity。每个渠道独立控制可用性，缺工具、缺权限或版本过低时明确告诉用户原因。

## 开工条件与边界

- B 已提供面板、会话、轮次归属和审批重放。C 已固定上游 v0.7 快照，能在预览包启动、回收桥接进程。E 已定义历史列表、读取、取消和错误返回格式。
- 本阶段负责渠道接入及 [F 组 10 个消息声明](../v0.7-events.md#jetbrains-独有的-107-个声明)。直接复用 E 的历史界面，订阅额度和单轮用量分别展示。跨渠道本地统计交给 G。
- 开工时 Kimi、OpenCode、Pi 缺少历史读端。现在由 [cliTools.ts](../../../src/cli/cliTools.ts) 统一声明九个 CLI 渠道的能力，三个入口都已经过样本验证。

## 实施单元

提交与验证结果见文末。勾选只表示实现与自动化验证完成。

- [x] **F1** `refactor(cli): route provider requests by runtime capabilities`

  串起 `src/cli/cliTools.ts`、`src/bridge/types.ts`、`CliStatusHandler.ts`、`CliModelsHandler.ts`、`SettingsHandler.ts` 和 `HistoryService.ts`。集中声明二进制、运行方式、历史、审批、附件与额度能力，统一控制菜单和宿主校验。用假 CLI 记录启动参数，验证命令解析、stdin、多行输入和取消。
- [x] **F2** `feat(cli): restore Grok and ZCode sessions`

  接入 C 的常驻运行时。Grok 用 ACP，ZCode 用 app-server。复用 `GrokHistoryReader.ts` 和 `ZcodeHistoryReader.ts`，拒绝前一轮迟到的工具和结束事件。补 Grok 额度查询。
- [x] **F3** `feat(history): add Kimi OpenCode and Pi readers`

  通过 `ai-bridge/channel-manager.js` 单次发送。参照上游 Java `provider/{kimi,opencode,pi}` 的 HistoryReader 和同名测试，为三种格式分别做只读样本。无法解析时保留其他记录，禁止回落到 Claude 历史。
- [x] **F4** `feat(cli): restore OMP DSH and MiniMax controls`

  同走单次桥接。OMP 使用 RPC，接入审批模式与额度。DSH 预设随会话保存，通过 `DshHostHandler.ts` 和 `DshBridgeCommand.ts` 区分取消会话与关闭共享主机。复核 `MiniMaxHistoryReader.ts` 对新版日志的支持。
- [x] **F5** `feat(cli): add Antigravity chat and history`

  注册内部键 `gemini`，只认通过 `ai-bridge/services/gemini/agy-binary-verifier.js` 校验的 `agy`。启用常驻模式、空闲回收、Auto、独立沙箱和额度。复用上游步骤解码，按实际 SQLite 能力启用历史。普通 Gemini CLI 不应出现在此渠道。
- [x] **F6** `feat(cli): check versions and gate Codex updates`

  接入 `check_cli_update` 和 `install_cli_update`。支持跳过该版或推迟 24 小时。只在确认由 Homebrew 管理的 Codex 上提供安装操作，执行前重查路径和版本，用户确认后等活跃回合结束。其他来源给出说明。用假安装器验证拒绝、失败和版本未变三条路径，均不能报成功。

## 逐渠道验收

为每行准备隔离的 CLI 主目录和两个同名工作区。依次选择模型、发送、停止、续聊、打开历史、切换另一页、重载。记录 CLI 版本、可用能力、跳过原因和证据。对支持附件的渠道加发一张图片。

再执行一次失败路径。让其中一页的假 CLI 在首段输出后断开，另一页继续对话。预期只有断开的页面结束等待，输入和附件可以手动重试。模拟旧进程恢复并返回过期消息，界面不能出现重复气泡、重复审批或旧额度。缺少历史读取能力时，应显示原因，不能把读取失败伪装成空列表。

| 渠道 | 专项操作 | 预期 |
| --- | --- | --- |
| Grok | 问答后拒绝一次工具请求 | 问题只答一次，工具被拒绝，额度与本轮费用分开 |
| ZCode | 用 0.18 样本恢复会话，模拟认证失败 | 线程和模型正确，失败不留下加载状态 |
| Kimi | 配对 `state.json` 与 `agents/main/wire.jsonl` | 标题、工作目录和工具顺序与原记录一致 |
| OpenCode | 分别打开 SQLite 与旧 JSON 样本 | 只读，历史不重复，思考与工具结果可见 |
| Pi | 在同一目录创建两份 JSONL，续接较早一份 | 继续指定会话，第二份未变 |
| OMP | 回答表单，切换审批模式再重载 | 表单按字段返回，权限模式不串页 |
| DSH | 两页连接同一 host，取消其中一页 | `dsh cancel` 命中该会话，另一页仍可用 |
| MiniMax | 分别探测 `mcode` 与 `minimax`，读取 0.7.x 样本 | 多行消息、附件和历史可恢复 |
| Antigravity | 分别模拟低于 1.1.15、支持版本和沙箱切换失败 | 老版本提示升级，支持版显示子代理、审批和历史，切换失败不沿用旧权限执行 |

## 完成与回退

- [x] 复用上游 `ai-bridge/services/` 下的 `grok/grok-ask-wiring.test.js`、`omp/html-form.test.mjs`、`dsh/cancel-service.test.js`、`gemini/persistent-agy-service.test.js`。补 VS 宿主到假 CLI 的集成断言，单跑上游测试不能替代实际接线验证。
- [ ] 在 Windows 补测带空格路径和 `.cmd` 多行输入。渠道未实测须单列，旧八渠道缺项不进入 H 的稳定发布。
- [x] 发生错发、串页或停止无效时，关闭该渠道的新入口，结束其所属任务并保留历史。旧渠道受损时退回上一套可用 VSIX。保留用户安装的 CLI，不自动降级。

## 执行记录

2026-12-17，macOS arm64，分支 `feature/0.2.1`。E 最终记录为 `3307eca`，开工时已有 `ee3ce9c`，保留其对 Codex 模型后缀的修复。上游只读核对 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。实现和成品验证入口截至 `6398e7c`。已完成九渠道的隔离模拟与成品代码级验证，真实界面、登录和外部服务均未验收。[人工步骤及回退](../verify-cli-providers.md) · [消息表](../v0.7-events.md#f-预览协议实测范围) · [补丁记录](../candidate/README.md#f-的补丁复核)

### 规则、失败边界与反向用例

| 单元和提交 | 负责最终判定的模块与失败保护 | 撤掉修复会失败的测试 |
| --- | --- | --- |
| F1 `504dc03` `3ba44f8` `bba0204` | cliTools 声明命令、运行方式、审批、模式、历史、附件和额度。cli-probe 在子进程复用解析器，CliSessionHandler 核对信任、绑定与路径，CliModelsHandler 按页取消旧查询。无效切换保留当前会话 | cli-routing-f 的跨渠道及未信任请求，cli-models-f 的乱序与页面关闭，cli-runtime-windows-f 的带空格多行参数 |
| F2 `15def2d` `2168586` `f9291ed` | CliRuntime、DaemonPool 和 ACP/app-server 原生轮次共同判定归属。Grok 回到旧权限时重载原生会话，ZCode 按原生 turn 过滤上一轮输出和审批。失败不占用另一页 | cli-runtime-acp-f 的问答、拒绝、认证失败、权限切换和迟到帧 |
| F3 `ddbefa4` `d6085e8` `bc8a8ba` `2eb0d6e` `6398e7c` | CliHistory 复核工作区、渠道、原生 ID。WireHistory 解析 Kimi 和 Pi，OpenCodeHistory 合并两代来源，SQLite 读独立副本并复核文件及 WAL。损坏记录不覆盖可读数据。VS 仅允许已核对的本地注记，拒绝 CLI 删除及跨仓读取 | cli-history-f、cli-runtime-history-f、cli-runtime-once-f、GrokHistoryReader、cliHistory，覆盖同名项目、旧 Pi、拒读图片、原文件不变与失败后保留活动页 |
| F4 `f71e882` `ea68aed` | OMP RPC 的表单按字段 ID 回答，审批限当前绑定。DSH 预设按工作区、目录、主机及原生 ID 保存，DshHostHandler.cancelSession 只认本轮目标，预设冲突不关闭共享服务。MiniMax 读取旧日志及 v2 索引 | cli-runtime-controls-f 的双页取消、表单重载、双命令图片，cli-routing-f 的存储失败与主机切换 |
| F5 `21d3dbd` | gemini 只接 agy，文件名和上游验证器都须通过。模式、独立沙箱、静默分钟与额度分开。切换失败保留原会话，禁止用旧权限或退回 print 重发。历史复用 stored-step-decoder | cli-runtime-agy-f 的旧工具、Auto、子代理、审批、沙箱重启失败，cliOptions 的拒绝回执，cli-history-f 的 SQLite 缺失 |
| F6 `5d66285` `ce1cf50` | CliUpdateService 只查固定来源，CodexHomebrew 核验标准前缀、Caskroom 链接、程序身份与版本。确认后等活跃轮结束，下载后复核，替换时禁止新的 Codex 请求。用户拒绝、路径变动、失败和版本未变均无成功提示 | cli-updates-f 的 13 个用例、cliUpdates 的延后与跳过、preview-launch 的独立包名和防覆盖 |

常驻和单次发送共用流适配，CliStream 只接受可识别的帧，单轮用量与订阅额度分开。保留上游长协议处理器与 JSX 结构，只在原生事件边界、权限切换及显示入口打补丁，便于比较后续上游改动。VS 的渠道选择与宿主门禁共用能力表。配置页大范围迁移、跨渠道统计及发布均未开展。

### 实测范围

在全新导出分别执行三个目录的 npm ci。测试从无凭据的环境启动，重设 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR、渠道目录及临时路径。仅使用合成工作区、用户数据、样本和本机回环。Node 24.22.0、npm 11.19.1。下表包括重复验证的子集，不能直接相加。

| 检查 | 结果 |
| --- | --- |
| npm run check:baseline | 固定 B 副本通过。宿主和脚本 544、桥接 748、前端 1,353。桥接缺显式 SDK 路径跳过 1 |
| npm run package:cli | 退出 0。含 npm run check、VSCE 打包与解包验证。宿主类型检查、共享前端测试与生产类型、VS 前端类型、扩展与 Webview 构建均通过 |
| 宿主及脚本 | 763 通过、0 跳过。F 专项单跑 66 通过。首跑发现 Grok 构造参数属性不兼容 Node 直接剥离类型，改为显式字段后重跑通过 |
| 桥接 | 2,516 项中 2,487 通过、29 跳过。Windows 17，MiniMax K12 捕获没有 reasoning 1，需单独指定 CLI 9、SDK 2。F 指定的 grok-ask-wiring、html-form、cancel-service、persistent-agy-service 另跑 58 项全过 |
| 前端 | 共享脚本 6、Vitest 324 文件 4,375 项、VS 模拟 DOM 21 文件 91 项全部通过。没有浏览器和 GUI 自动化 |
| Claude SDK 回环 | 临时安装 0.3.182、0.3.311，分别指定 CLAUDE_COMMAND_TEST_SDK_PATH 和 CLAUDE_IMAGE_TEST_SDK_PATH，commands、images 两个集成文件每版 10 通过 |
| Codex CLI 回环 | [D 的双版本矩阵](04-codex.md#执行记录) 启用 CODEX_CLI_REQUIRE_REAL。0.146.0 通过 475，跳过 Windows 1 与旧版不支持的异步问答 5。0.163.0 通过 480，跳过 Windows 1。源码与 F 解包宿主各版本再分别通过 2 项原生回环，含冷恢复、审批、归档与项目隔离 |
| 静态审计与补丁 | 两个上游区间通过。22 组共 113 个路径，从原始提交回放并逐个校验 blob。source.json、正式版本号和锁文件未改 |
| 解包 | unzip 完整性检查通过，414 条。Node 24.22.0、20.20.2 分别验证同一 VSIX，各 22 组 113 项全部通过。核对 ESM、CSS、字体、图片、内联 Worker、运行时依赖、sql.js WASM、daemon ready 与 heartbeat。Node 20 用 WASM 制作样本，宿主缺少原生 SQLite 时验证明确失败 |
| 安装与回退 | VS Code CLI 1.147.0 arm64，当前与 legacy 各一套临时目录。F 的 412 个文件均与解包一致，package.json 仅剔除安装器 metadata 后比较。第三套目录强制安装 E → F → E，每次逐文件核对，最后无 F 探测脚本残留 |

### 交付与限制

- 根目录 `ccgui-phase-f-preview.vsix`，5,051,392 字节，SHA-256 为 `7994136abe907000b7c9a5895e94786bb29ecbc4370dedc3c251a8001dfbd317`。使用 `npm run package:cli` 重建，同名保护见 [手测文档](../verify-cli-providers.md)。
- 保留本机既有 `ccgui-phase-e-preview.vsix`，实物 SHA-256 为 `417e8b60b54afb21a8e0d6aa9fd081d8e7c3cc14b57988af0d0e95142031596b`。它和 E 记录里的旧摘要不同。回退验证使用本机原件。两版扩展均为 `MossX.vscode-cc-gui@0.2.0`。
- 模拟版本与逐项预期见 [离线验收矩阵](../verify-cli-providers.md#逐渠道专项)。ZCode 使用桌面应用 .cjs 入口，版本由模拟样本标定。agy 最低 1.1.15，模拟 1.5.0 的 ACP 路径和低于门槛的 1.1.14，最低版通过探测不代表具有新版 ACP 全部能力。宿主原生 SQLite 能力和外部 Node 版本需分开核对。OpenCode 有旧 JSON 时保留可读记录，混合来源部分失败暂未增加独立警告。
- Windows 仅模拟了 .cmd 解析、空格路径和中英文多行。供应商账号、真实服务、真实 Homebrew 写入、其他平台及真实 IDE 均待验。安装锁仅覆盖当前扩展宿主，其他窗口和终端仍需先停止任务。Vite 的大分块提示和 Code CLI 的 url.parse 弃用提示不影响本轮退出码。
- 故障时从 cliTools 的 preview 集合撤下受影响渠道，停止所属任务并保留日志和历史。用户可关闭测试窗口后运行 `npm run try:history` 回到独立的 E。未授权继续下一阶段。
