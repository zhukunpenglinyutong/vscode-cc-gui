# 04 · D 接入 Codex 原生 CLI 和线程管理

讨论稿 · 未实施 · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**交付目标**　在预览版中只安装 Codex CLI 就能聊天、处理审批、查看差异、停止并恢复原线程。两个面板同开一条线程时，只有持有该线程写入权的面板能发送。预计 10–16 人日。

## 开工条件与分工

- [ ] B 已能按面板和会话代次投递消息、拒绝过期回执。C 已在独立预览 VSIX 中接入固定的 v0.7 源码，Claude 双页回归通过。
- [ ] 准备临时 HOME、独立 CODEX_HOME、两个工作区副本和阻塞式、异步式两套 CLI 样本。记录每套样本解析出的 CLI 路径与版本，移除继承的 API 凭据。
- [ ] 对照消息清单 D 的 24 项。D 提供原生数据、请求结果和控制动作。E 负责通用历史分页、跨页定位和聊天展示。G 负责会话供应商和备份。

## 建议提交顺序

每个提交配套失败用例和修复。开发中只开放通过验证的能力，宿主新增的路由与测试建议放在 `src/bridge/`、`src/__tests__/`。

- [ ] **D1** `feat(codex): resolve the native CLI without the legacy SDK`
  从 `src/bridge/handlers/DependencyHandler.ts`、`src/codexCliIntegrity.ts` 和设置向导检查所有旧 SDK 门槛。复用上游 `ai-bridge/services/codex/codex-cli-resolver.js` 的 CLI 解析，保留旧安装目录里可用的 CLI。缺失、版本过旧、进程启动失败要给出不同提示。Claude SDK 检查保持原样。
- [ ] **D2** `feat(codex): bind persistent threads to their session owners`
  在 `src/bridge.ts` 当前进程入口接预连接、发送、停止与释放。用宿主保存的 channelId、sessionEpoch、runtimeGeneration 校验 `codex_event`，再按线程、轮次和条目投递。建议增加线程归属表。断线后的旧事件作废，发送结果不明时保留草稿，避免自动重发。
- [ ] **D3** `feat(codex): route questions and approvals across reloads`
  对照上游 `CodexInteractionHandler.java` 和 `CodexInteractionRegistry.java`。按 interactionKey 保存待答项，校验 dialogToken 和 deliverySequence。答复与 `codex.abortTurn` 绕开发送队列。恢复仍有效的问题、拒绝旧页面答复，分别验证同步阻塞和异步问答。
- [ ] **D4** `feat(codex): enforce effective modes and review workspace changes`
  分开处理协作模式、审批预设和沙箱。设置被拒绝时明确提示，暂停依赖新权限的操作。接入执行计划、审查、压缩及工作区 Diff，审批前显示本次拟改内容，撤销复用 A 的文件保护。每个动作都有成功、失败或已取消的结束状态。
- [ ] **D5** `feat(codex): expose native catalogs and quota`
  对接上游 `webview/src/hooks/useCodexNativeCatalog.ts`。按实际能力开放 Ultra，隔离单个损坏技能。MCP 原生查询与重载走 `codex.getMcpStatus` 和 `codex.reloadMcp`，写入走宿主配置保护。切账号或供应商时清掉旧额度，明确无额度数据的状态。
- [ ] **D6** `feat(codex): provide scoped native history reads`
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

- 起止提交、预览包及 CLI 版本　____
- 通过证据、未通过项与复测结论　____
- 交给 E 的样例位置、回退验证　____
