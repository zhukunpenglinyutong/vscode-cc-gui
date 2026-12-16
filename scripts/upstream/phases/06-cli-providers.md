# 06 · F 恢复八个 CLI 渠道并接入 Antigravity

讨论稿 · 未实施 · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**阶段目标**　升级后，原有用户仍能在自己的渠道继续工作。先让八个旧渠道逐个通过验收，再开放 Antigravity。每个渠道独立控制可用性，缺工具、缺权限或版本过低时明确告诉用户原因。

## 开工条件与边界

- B 已提供面板、会话、轮次归属和审批重放。C 已固定上游 v0.7 快照，能在预览包启动、回收桥接进程。E 已定义历史列表、读取、取消和错误返回格式。
- 本阶段负责渠道接入及 [F 组 10 个消息声明](../v0.7-events.md#jetbrains-独有的-107-个声明)。直接复用 E 的历史界面，订阅额度和单轮用量分别展示。跨渠道本地统计交给 G。
- 当前 [cliTools.ts](../../../src/cli/cliTools.ts) 将 Kimi、OpenCode、Pi 排除在历史支持名单外。在各自读端验证通过后再开启入口。

## 建议提交顺序

每个提交带上对应的失败用例和修复。以下标题可直接用作提交说明，渠道需要分开回退时再按渠道拆分。

- [ ] **F1** `refactor(cli): route provider requests by runtime capabilities`

  串起 `src/cli/cliTools.ts`、`src/bridge/types.ts`、`CliStatusHandler.ts`、`CliModelsHandler.ts`、`SettingsHandler.ts` 和 `HistoryService.ts`。集中声明二进制、运行方式、历史、审批、附件与额度能力，统一控制菜单和宿主校验。用假 CLI 记录启动参数，验证命令解析、stdin、多行输入和取消。
- [ ] **F2** `feat(cli): restore Grok and ZCode sessions`

  接入 C 的常驻运行时。Grok 用 ACP，ZCode 用 app-server。复用 `GrokHistoryReader.ts` 和 `ZcodeHistoryReader.ts`，拒绝前一轮迟到的工具和结束事件。补 Grok 额度查询。
- [ ] **F3** `feat(history): add Kimi OpenCode and Pi readers`

  通过 `ai-bridge/channel-manager.js` 单次发送。参照上游 Java `provider/{kimi,opencode,pi}` 的 HistoryReader 和同名测试，为三种格式分别做只读样本。无法解析时保留其他记录，禁止回落到 Claude 历史。
- [ ] **F4** `feat(cli): restore OMP DSH and MiniMax controls`

  同走单次桥接。OMP 使用 RPC，接入审批模式与额度。DSH 预设随会话保存，通过 `DshHostHandler.ts` 和 `DshBridgeCommand.ts` 区分取消会话与关闭共享主机。复核 `MiniMaxHistoryReader.ts` 对新版日志的支持。
- [ ] **F5** `feat(cli): add Antigravity chat and history`

  注册内部键 `gemini`，只认通过 `ai-bridge/services/gemini/agy-binary-verifier.js` 校验的 `agy`。启用常驻模式、空闲回收、Auto、独立沙箱和额度。复用上游步骤解码，按实际 SQLite 能力启用历史。普通 Gemini CLI 不应出现在此渠道。
- [ ] **F6** `feat(cli): check versions and gate Codex updates`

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

- [ ] 复用上游 `ai-bridge/services/` 下的 `grok/grok-ask-wiring.test.js`、`omp/html-form.test.mjs`、`dsh/cancel-service.test.js`、`gemini/persistent-agy-service.test.js`。补 VS 宿主到假 CLI 的集成断言，单跑上游测试不能替代实际接线验证。
- [ ] 在 Windows 补测带空格路径和 `.cmd` 多行输入。渠道未实测须单列，旧八渠道缺项不进入 H 的稳定发布。
- [ ] 发生错发、串页或停止无效时，关闭该渠道的新入口，结束其所属任务并保留历史。旧渠道受损时退回上一套可用 VSIX。保留用户安装的 CLI，不自动降级。

## 执行记录

提交 SHA ____　已验收渠道 ____　未测与原因 ____　验证记录 ____　回退结果 ____
