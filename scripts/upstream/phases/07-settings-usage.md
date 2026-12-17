# 07 · G 供应商、Hooks 与本地使用统计

> 设置页的后续工作见 [G+ 设置中心](07b-settings-center.md) 和 [独立手测步骤](../verify-settings-center.md)。下文记录 G1–G5 原始交付，铃铛入口在 G+ 中已被标题栏齿轮取代。两包均保留。

2026-12-17 · G1–G5 已开发，待 [人工验收](../verify-settings-usage.md) · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**阶段目标**　一页可以临时更换供应商而不影响其他对话，用户可以预览、备份和恢复配置。打开统计页即可查看六类本机日志的汇总，关闭页面后停止扫描。三项能力分别验收和回退。

## 开工条件与边界

- 复用 A 的配置读写、并发检查和失败回滚，B 的页面归属，C 的 Claude 配置目录解析，D 的 Codex CLI 能力检测。统计读取 F 确认的日志位置，不依赖每个 CLI 都已安装。
- 本阶段处理 [G 组 14 个消息声明](../v0.7-events.md#jetbrains-独有的-107-个声明)。旧 `tt_*` 和 `get_usage_statistics` 留给旧版回退。用户已安装的 TokenTracker 保持原样，不将旧聚合值叠加到新统计。
- 准备两套临时 HOME、独立的 Claude 配置目录、CODEX_HOME 和工作区副本。用合成凭据与日志执行测试，日志和失败截图不得包含令牌、完整配置或对话正文。

## 实施单元

- [x] **G1** `feat(providers): bind suppliers to individual sessions`

  在 [ProviderHandler.ts](../../../src/bridge/handlers/ProviderHandler.ts) 区分会话选择与全局切换。参照上游 `handler/provider/SessionSupplierOperations.java` 与 `ai-bridge/config/session-supplier.js`，校验会话 ID 和 bindingToken。发送时冻结路由，过期选择不得影响下一轮。供应商已删除时提示重新选择。
- [x] **G2** `feat(providers): preview and restore provider backups`

  复用 `ProviderStore.ts` 与 `CodexSettingsStore.ts`。分别接入 Codex 的 cc-switch 导入和 `provider_backup`。原生选文件后由宿主保存选取令牌与摘要，展示新增、冲突、跳过及敏感字段风险。确认时重验摘要，变更后必须重新预览。按上游 `settings/ProviderBackupCodec.java` 验证明文和密码保护备份互通。
- [x] **G3** `feat(hooks): manage scoped Claude and Codex hooks`

  对照上游 `docs/testing/hooks-management.md` 实现来源列表、查看、保存、恢复和开关。默认收起源码与差异。Claude 编辑只改目标 hooks 节点，写共享项目文件前确认，备份留在工作区外。Codex 切换项目 Hook 只写用户偏好。只读或受管来源禁止修改。启用不授予工作区信任，测试不执行脚本。
- [x] **G4** `feat(usage): scan local logs with resumable checkpoints`

  从 [UsageStatisticsHandler.ts](../../../src/bridge/handlers/UsageStatisticsHandler.ts) 启动独立 Node 任务。参照上游 `usage/UsageScan.java`、`UsageParser.java` 和 `UsageCache.java`，按配置目录隔离缓存，提交计量结果与读取位置后再推进游标。只读源文件，按任务 ID 取消和续扫。部分不可读时列出失败来源，其他来源继续。
- [x] **G5** `feat(usage): display usage reports and export summaries`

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

## 待人工签收和回退复核

- [ ] **配置**　在两个会话分别选供应商，比较切换前后的全局文件。切回、重载、错误密码、预览后外部改写和中途写入失败逐项验证。扩展 `src/__tests__/ProviderStore.test.mts`、`CodexSettingsStore.test.mts`，参照上游 `webview/e2e/session-supplier-menu.spec.ts` 的行为，自动化限于模拟 DOM 和生产协议。
- [ ] **Hooks**　禁用两个同组项目 Hook，再反序恢复。确认顺序、无关字段和原脚本保留。拒绝迟到的确认。参照上游 `test/codex-hooks-native.test.mjs` 与 `HooksSettingsSection/index.test.tsx`。
- [ ] **统计**　对照上游 `UsageScanTest.java` 和 `UsageImageTest.java` 迁移样本。在真实 320 px 侧栏切周期、暂停续扫、重试失败来源、导出 CSV 和分享图。取消保存后仍可操作。旧日志清理后已计用量保留，界面不上传数据。
- [ ] **回退**　按故障模块分别关闭入口。停掉所属任务，统计缓存独立保留。配置回退前核对当前版本，遇外部修改只提示差异。不得用旧备份覆盖另一 IDE 的新配置。

## 执行记录

分支 `feature/0.2.1`，承接 F 的 `955d58d`。只读对照 JetBrains `2a88d5f6e9331f6fe909f63edede17113db4cda3`。候选实现为 `9c147a1`。所有可执行改动均为本地提交，保持扩展版本 0.2.0。上面的四个未勾选项留给用户核对真实 IDE 行为。未进入 H。

### 方案与实现

沿用 B 的文档代次与会话修订、A 的配置事务、C/D 的可信目录和 F 的渠道归属。聊天页输入区的配置菜单负责会话选择。铃铛下的三个按需加载页面分别负责供应商、Hooks 和统计，切换绑定时清理页面资源。宿主决定写入、目标和进程归属，前端只提交意图，收到匹配结果后更新已确认状态。[协议与失败路径](../v0.7-events.md#g-预览协议实测范围) 对应上游 14 个声明。

| 单元及提交 | 最终决策与保护 | 撤回时应失败的回归用例 |
| --- | --- | --- |
| G1 · `c8a9f19`、`030f463`、`1d6d663`、`f142313` | ProviderHandler 只分流，SessionSuppliers 和 sessionSupplierCatalog 以工作区、cwd、配置根、原生会话、页、菜单令牌和版本核对选择。已确认历史仅保存供应商 ID，运行中切换留到下一轮。桥接复核请求级指纹，删除、未授权或原生文件变动拒发，保留全局选择、其他页和当前轮 | session-suppliers-g 的双页冻结、原生登录替换与 #2099，sessionSuppliers 的过期回执，api-config 和 session-supplier 的继承环境隔离 |
| G2 · `a9c53c4`、`e0f9daa`、`7d37267` | ProviderBackupHandler 保存原生选取令牌，ProviderStore 和 CodexSettingsStore 共用预览与写前核验。仅添加所选条目，同名另存，等价跳过。外部写入、错误密码和过期确认保留原内容、授权及激活状态。导出以同目录私有临时文件独占发布 | ProviderStore、CodexSettingsStore、providerBackupCodec、provider-backup-g 的选取失效、竞态目标和重复导入，providerBackup 的错页和超时 |
| G3 · `37f3f97`、`0e383b6` | HooksHandler 只接受本页编辑授权。HookStore 与 HookFiles 识别七个固定位置，只编辑声明，写入复核脏文档、权限、版本和原生确认。Claude 在扩展私有存储保留停用顺序，Codex 项目开关只改用户偏好。拒绝受管路径、链接和越界文件，不增加信任，不执行脚本 | hooks-g 的同组反序、外部冲突、确认过期、状态补偿和恢复缺失节点，hooks 与 HooksSettingsSection 的保留草稿 |
| G4 · `37e374c`、`9746553`、`8f67557`、`9c147a1` | UsageJobs 每页管理一个独立 Node 子进程，runtime/usage 读固定路径。计量和游标同事务，按根目录与时区隔离，源缺失保留缓存，读失败可按源重试，文件描述符由打开者独占关闭 | usage-scan-g 的 130/25、增量、压缩、活动 WAL、缓存损坏和跨块取消，usage-jobs-g 的错页停止和失效帧，settings-profile-g 的失效 Claude 目录 |
| G5 · `e52f6f4`、`7d37267` | useUsage 和 report.worker 按扫描 ID、过滤序号更新小时汇总，切换周期不启动扫描。UsageExport 只接受每日数值 CSV 与指定规格 PNG，关闭时撤销待保存。已存在文件及用户取消的目标不变 | usage 的旧帧、隐藏续扫与复制拒绝，usage-export-g 的非法数据、取消和过期原生选取 |
| 集成 · `be77108` | 独立包和隔离启动器，保留 E/F 模拟器。解包宿主经实际页面路由验证两种导入、Hooks 和扫描，第二页没有收到回执 | settings-profile-g、vsix 和解包后的会话供应商用例 |

- 原生 Claude、Codex 只允许使用已激活且已授权的登录项。托管 Codex 配置缺少独立凭据时，只有活动项可在原生路由吻合且版本一致时使用原生配置。依赖任意 shell 密钥的回退被拒绝。Claude 保留来自 shell 的区域和 AWS_PROFILE 兼容。会话选择不会把这些值写回用户配置。
- 备份按引擎，版本 1。密码模式按固定上游使用 PBKDF2-HMAC-SHA256 600,000 次及 AES-256-GCM，密码通过 VS 原生输入，明文另行确认。每次操作 180 秒有效，备份限 8 MiB、2,000 条，cc-switch.db 限 64 MiB。备份或恢复不携带激活和登录授权。受保护的已有目标和不支持硬链接的文件系统会拒绝导出，请选可写本地目录中的新文件名。
- Claude 三个来源为用户、共享项目、本地覆盖。Codex 用户和项目各有 config.toml、hooks.json。JSONC 与 TOML 解析定位节点，保留声明外字段与注释。原生写入确认在 24 秒后失效。每个目标在 globalStorage 的 hooks-v1 下最多保留 20 份编辑备份，编辑会话只能恢复本次最近且版本匹配的备份。
- 扫描器按 64 KiB 分块读取，常规日志约每 8 MiB 或 64 个文件提交。大文件追加复核文件身份及先前区间首尾样本。DSH 新版本整份有效后替换，活动数据库有非空 WAL 或回滚日志时不读取未提交内容。统计缓存与旧 TokenTracker 分离，仅传最多 256 条一批的小时汇总。无新数据时直接使用上次快照。统计和导出不上传数据。
- 价格表及 TokenTracker 许可位于 [runtime/usage](../../../runtime/usage/)，分别与上游 `dedf934`、`7acd4ce` 对象一致。缺价计入 token，已知部分显示费用下限，全缺价显示「—」。分享图使用 VS Code 标识，不含上游商店链接。剪贴板通过 Webview 的图片权限写入，拒绝时可改用本地保存。

### 对账、故障与性能

1. 真实预览宿主启动独立进程，对 [六源样本](../verify-settings-usage.md#g4g5--六源对账和分享) 返回 Claude 155、Codex 60、Antigravity 30、DSH 24、Gemini 14、OpenCode 15，共 298。Claude 重复首条、暂停、续扫及归档后保持输入 130、输出 25。另测子代理、分项缓存价格、缺价模型、Gemini 归零、DSH 多版本及 Zstd、OpenCode 新旧库和历史 JSON、Antigravity 生成元数据与缺表步骤。
2. 显式 Claude 根失效原先导致整个任务失败。新增宿主测试先出现 failed，修复后该源标错，其余五源继续，不读其他账号。导出目标在发布前被外部创建的竞态也先复现，修复后原文件完整保留。
3. 20 万条样本暴露跨块中止后 Stream 异步关闭已复用描述符的问题。回归在修复前连续三次出现 SQLite I/O 错误。改用单一所有者的定位读取后，同进程中断续扫得到 200,298，再扫 0 个文件、0 字节。另经独立进程在 read 期间 SIGTERM 退出，重启及重复扫描均得到 200,298。
4. 隔离 Node 24.22.0 执行 `node --max-old-space-size=64 scripts/benchmark-usage.mjs`，合成 10 万条 71,388,890 字节。一次本机实测首次读取 1,175 ms，重扫读取 0 字节、1 ms，追加 715 字节只解析增量、88 ms。峰值 RSS 129,888 KiB，含 SQLite 原生内存。该数据用于复测参考，签名探测不计入解析字节数，增量计量后仍需重建汇总。

### 自动化检查

从实现提交导出独立副本，在根目录、webview、ai-bridge 分别运行 npm ci。使用隔离 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR、渠道目录、临时与工作区目录，清除继承凭据。开发检查使用 Node 24.22.0、npm 11.19.1。结果包含重复覆盖的集合，不相加。

| 调用范围 | 实测结果 |
| --- | --- |
| `npm run check:baseline` | B 固定副本通过，宿主和脚本 544，桥接 748，前端 1,353。桥接因未指定 SDK 跳过 1 |
| `npm run package:settings` 内的 `npm run check` | prepare:webview、宿主 tsc、test:ext、test:bridge、共享前端脚本和 Vitest、测试及生产类型检查、VS 模拟 DOM 和 tsc、扩展与 Webview 构建通过 |
| 宿主及脚本 | 821 项通过，0 跳过。另跑 settings-profile-g 和 usage-*-g 共 19 项通过 |
| 桥接 | 2,521 项中 2,492 通过，29 跳过。Windows 平台专属 17，MiniMax K12 捕获无 reasoning 1，未显式指定 CLI 9、SDK 2。后两类另做版本矩阵 |
| 前端 | 共享脚本 6 项、共享 Vitest 324 文件 4,375 项、VS 模拟 DOM 25 文件 100 项全部通过。构建有大分块提示 |
| G1 及 G2 专项 | 供应商隔离 63 项通过。固定提交的 ProviderBackupCodec.java 临时副本与 TS 按 Claude、Codex 两个引擎，明文及 Unicode 密码两种模式，双向互通 8 项通过 |
| Claude SDK | 使用临时安装的 0.3.182、0.3.311 显式指定 commands、images 集成测试路径，两版各 10 项通过。仅本机回环 |
| Codex CLI | 指定 CODEX_CLI_REQUIRE_REAL 并指向隔离安装。0.146.0 通过 475，跳过 1 个 Windows 和 5 个旧版不支持的异步问答。0.163.0 通过 480，跳过 1 个 Windows。另用 0.163.0 运行固定上游的 codex-hooks-native 通过 1 项。源码两版各 2 项原生聊天及历史回环通过 |
| 补丁及跟版 | [两个静态区间](../sync.md#1-今天就能复核) 通过，[26 组 135 个补丁路径](../candidate/README.md#g-补丁复核) 回放与逐文件哈希核对通过。未调整上游快照、lastVerified 或 lastPublished |
| 解包及运行 | `npm run package:settings` 退出 0。unzip 完整性通过，共 427 项。Node 24.22.0 和 20.20.2 针对相同 SHA-256 的 VSIX 各 24 组、131 项通过，均无跳过。校验前端、内联 Worker、桥接 heartbeat、价格许可与 WASM。解包后两个 Codex 版本各 2 项回环通过，另复跑 20 万条子进程取消与恢复 |
| 无界面安装 | macOS arm64，VS Code CLI 1.147.0。当前和 legacy 两套独立目录各匹配 425 个扩展文件。第三套 F → G → F 逐次核对 412、425、412 个文件与文件集合，另对比安装清单。package.json 仅忽略安装器添加的 __metadata。未启动 IDE 窗口 |

### 安装包与回退

- 最终 G 包为仓库根目录 `ccgui-phase-g-preview.vsix`，5,093,544 字节，SHA-256 为 `c44ba283b90ea128d7b4bdf12273eeef4ebf86e6e8f0e96617ea001061ee70c2`。构建命令为 `npm run package:settings`，不会覆盖同名文件。离线入口为 `npm run try:settings`，另有 `-- --legacy` 和 `-- --install-only`。完整步骤见 [25 项人工验收](../verify-settings-usage.md)。
- 本机原有 `ccgui-phase-f-preview.vsix` 保持原样。实际 SHA-256 为 `82565270ffddbcca28b832ebc1be86231a88c94354eeb845364ad4bfb865c79a`，与第六阶段文档记录不同。回退测试针对该本机原件，未据此推断与旧记录完全相同。两包均为 `MossX.vscode-cc-gui@0.2.0`。
- 单项回退按 [手测第 25 项](../verify-settings-usage.md#回归与回退) 撤销当前会话选择、退出未完成的导入、按版本恢复 Hooks 或停止统计。若需在维护版中独立下线入口，分别收起 ConfigSelect 的会话项或 LocalSettings 的 providers、hooks、usage 项，同步关闭相应预览消息分发和释放所属任务。不得自动迁移或删除配置和统计缓存。整包回退用 `npm run try:cli`，安装旧版不会自动撤回已写入的业务数据。

### 已知边界

- 安装、模拟 DOM 和进程协议不能证明真实 320 px 布局、焦点、原生对话框和剪贴板可用。未执行 GUI 自动化、真实账号调用、Windows、Linux 或远程宿主测试。VSCE 报文件数提示，VS Code CLI 有 url.parse 弃用提示，均未影响本次退出码或内容核对。
- 扫描限单条 32 MiB、整份结构化 JSON 64 MiB。缺少原生 SQLite 时依赖 sql.js，数据库或旧缓存超过 128 MiB 需换具备原生 SQLite 的 Node。缺少 Zstd 解压时 DSH 部分可用。非空 WAL 和回滚日志需先等写入方关闭。源文件原地改写中段且同时增长时，首尾采样不能保证发现所有改写。已清理日志的缓存不会自动从总量中扣除。
- 导出与恢复只面向已保存的供应商记录。受管配置路径不开放编辑，项目 Hook 开关不代表原生 CLI 已信任项目或会执行该 Hook。费用依赖固定快照和日志完整性，不能用于核销实际账单。
