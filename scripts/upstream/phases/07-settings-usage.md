# 07 · G 供应商、Hooks 与本地使用统计

讨论稿 · 未实施 · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**阶段目标**　一页可以临时更换供应商而不影响其他对话，用户可以预览、备份和恢复配置。打开统计页即可查看六类本机日志的汇总，关闭页面后停止扫描。三项能力分别验收和回退。

## 开工条件与边界

- 复用 A 的配置读写、并发检查和失败回滚，B 的页面归属，C 的 Claude 配置目录解析，D 的 Codex CLI 能力检测。统计读取 F 确认的日志位置，不依赖每个 CLI 都已安装。
- 本阶段处理 [G 组 14 个消息声明](../v0.7-events.md#jetbrains-独有的-107-个声明)。旧 `tt_*` 和 `get_usage_statistics` 留给旧版回退。用户已安装的 TokenTracker 保持原样，不将旧聚合值叠加到新统计。
- 准备两套临时 HOME、独立的 Claude 配置目录、CODEX_HOME 和工作区副本。用合成凭据与日志执行测试，日志和失败截图不得包含令牌、完整配置或对话正文。

## 建议提交顺序

- [ ] **G1** `feat(providers): bind suppliers to individual sessions`

  在 [ProviderHandler.ts](../../../src/bridge/handlers/ProviderHandler.ts) 区分会话选择与全局切换。参照上游 `handler/provider/SessionSupplierOperations.java` 与 `ai-bridge/config/session-supplier.js`，校验会话 ID 和 bindingToken。发送时冻结路由，过期选择不得影响下一轮。供应商已删除时提示重新选择。
- [ ] **G2** `feat(providers): preview and restore provider backups`

  复用 `ProviderStore.ts` 与 `CodexSettingsStore.ts`。分别接入 Codex 的 cc-switch 导入和 `provider_backup`。原生选文件后由宿主保存选取令牌与摘要，展示新增、冲突、跳过及敏感字段风险。确认时重验摘要，变更后必须重新预览。按上游 `settings/ProviderBackupCodec.java` 验证明文和密码保护备份互通。
- [ ] **G3** `feat(hooks): manage scoped Claude and Codex hooks`

  对照上游 `docs/testing/hooks-management.md` 实现来源列表、查看、保存、恢复和开关。默认收起源码与差异。Claude 编辑只改目标 hooks 节点，写共享项目文件前确认，备份留在工作区外。Codex 切换项目 Hook 只写用户偏好。只读或受管来源禁止修改。启用不授予工作区信任，测试不执行脚本。
- [ ] **G4** `feat(usage): scan local logs with resumable checkpoints`

  从 [UsageStatisticsHandler.ts](../../../src/bridge/handlers/UsageStatisticsHandler.ts) 启动独立 Node 任务。参照上游 `usage/UsageScan.java`、`UsageParser.java` 和 `UsageCache.java`，按配置目录隔离缓存，提交计量结果与读取位置后再推进游标。只读源文件，按任务 ID 取消和续扫。部分不可读时列出失败来源，其他来源继续。
- [ ] **G5** `feat(usage): display usage reports and export summaries`

  接入上游 `webview/src/components/UsageStatistics/useUsage.ts` 和报表 Worker。页面隐藏、关闭或暂停时发送 `usage_stop`，拒绝旧任务回调。切换日期和来源只重算汇总。保留 `src/main/resources/usage/` 的价格来源和许可，缺价时标明下限。CSV 只导出每日数值与来源，PNG 使用 VS 品牌，保存取消回传空结果。

## 六源统计验收

每行准备预先算好输入、输出和缓存用量的固定样本。比较首次全扫、再次扫描、半途暂停后续扫的结果，再追加一轮确认只计新增数据。

增加一个可手算的最小用例。固定同一模型和日期，两条有效记录的输入分别为 100 和 30，输出分别为 20 和 5。重复投递首条，暂停并恢复后预期仍为输入 130、输出 25。复制同一会话的归档文件后再次核对。另加缺价模型，所有 token 计入总数，费用仅计已知部分并标为下限。

| 来源 | 特殊样本 | 通过标准 |
| --- | --- | --- |
| Claude Code | 同一助手消息多次出现，含子代理和缓存读写 | 按消息去重，缓存读写分开，子代理不虚增用户轮数 |
| Codex | 活跃与归档记录、累计快照 | 移到归档后不翻倍，连续快照按增量 |
| Antigravity | 含生成元数据的数据库、缺表回退样本 | 优先元数据，缺表按步骤读取，不重复合计 |
| DSH | 同一会话多个版本及 Zstd 文件 | 只取最新有效版本，无解压能力时明确提示部分可用 |
| Gemini CLI | 累计计数中途归零 | 重置后重新累计，与 Antigravity 分列 |
| OpenCode | 新旧 SQLite 表和历史 JSON | 选匹配读端，重复快照不增量，不修改源库 |

## 完成与回退

- [ ] **配置**　在两个会话分别选供应商，比较切换前后的全局文件。切回、重载、错误密码、预览后外部改写和中途写入失败逐项验证。扩展 `src/__tests__/ProviderStore.test.mts`、`CodexSettingsStore.test.mts`，复用上游 `webview/e2e/session-supplier-menu.spec.ts`。
- [ ] **Hooks**　禁用两个同组项目 Hook，再反序恢复。确认顺序、无关字段和原脚本保留。拒绝迟到的确认。参照上游 `test/codex-hooks-native.test.mjs` 与 `HooksSettingsSection/index.test.tsx`。
- [ ] **统计**　对照上游 `UsageScanTest.java` 和 `UsageImageTest.java` 迁移样本。在真实 320 px 侧栏切周期、暂停续扫、重试失败来源、导出 CSV 和分享图。取消保存后仍可操作。旧日志清理后已计用量保留，界面不上传数据。
- [ ] **回退**　按故障模块分别关闭入口。停掉所属任务，统计缓存独立保留。配置回退前核对当前版本，遇外部修改只提示差异。不得用旧备份覆盖另一 IDE 的新配置。

## 执行记录

提交 SHA ____　配置与 Hooks 证据 ____　六源对账结果 ____　缺项及原因 ____　回退结果 ____
