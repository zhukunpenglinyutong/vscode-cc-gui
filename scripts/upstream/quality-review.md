# 0.2.x 开工前代码质量审查

2026-12-16 · 产品基线 `8fef3da` · [开发规范](../../AGENTS.md) · [阶段 A](phases/01-baseline.md)

**建议先建立完整检查，再逐项修复历史删除、撤销、配置切换与凭据日志。** 修复前不要用真实数据尝试这些操作，也不建议将当前构建作为新的修复包发布。现有代码已经有 Handler、服务、纯函数和 Hook，优先把同一条业务规则收拢到一处，沿用这些边界。

## 可能造成数据损失或泄露的四个问题

以下实验在隔离副本中加载生产类，使用内存文件系统、模拟 Webview 和合成数据，拦截写入、删除和 Git 恢复。记录的是代码尝试执行的动作，未操作真实用户文件。标为“静态”的结论只核对了调用链。

### 1. 历史删除会波及其他项目和渠道 · A3

- **实测**　工作区 P 请求删除一条 Claude 会话。记录到三个删除目标，包括 Q 的同 ID 会话和一条只在正文引用该 ID 的 Codex 归档。传入含 `sessionIds`、`provider` 和 `requestId` 的批量对象，返回 `success: true`、`deleted: 0`，请求号丢失。
- **原因**　[通用删除](../../src/bridge/services/HistoryService.ts#L1709) 先尝试 Grok，再遍历所有 Claude 项目并在 Codex 正文查找 ID。[批量入口](../../src/bridge/services/HistoryService.ts#L1004) 把非数组当空列表。[前端](../../webview/src/hooks/useSessionManagement.ts#L357) 不等回执就移除记录，还可能打断当前会话。静态检查还发现 [Grok 的目录解析](../../src/bridge/services/GrokHistoryReader.ts#L615) 缺少对项目目录本身的排除，且[删除会递归执行](../../src/bridge/services/GrokHistoryReader.ts#L130)。
- **验收**　只允许宿主列表中唯一且空闲的目标。P 成功后对比 Q 和第三条记录的原始字节。忙碌、缺失、越界、无归属及超时均保留记录。交换回执顺序或切页不能清空当前对话。

### 2. 撤销会猜测目标，部分失败也能清空列表 · A2

- **实测**　同一片段出现两次时，服务选择最后一次写回。缺补丁时尝试整文件恢复到 HEAD。只传创建状态且模拟回收站失败后，又请求永久删除。三项中两项返回成功、一项失败，整体仍回传 `success: true`。
- **原因**　[撤销服务](../../src/bridge/services/DiffService.ts#L240) 根据前端状态决定删除，逆操作只要部分命中就可写回。[状态面板](../../webview/src/components/StatusPanel/StatusPanel.tsx#L235) 看到成功即清空全部。静态检查发现[刷新](../../src/bridge/handlers/FileHandler.ts#L97) 未先检查未保存修改就执行 revert。
- **验收**　宿主验证创建凭证、真实路径、文档版本、脏状态与当前内容。能唯一逆转整组操作时才写回，保留用户修改、BOM 和换行。冲突文件只读可查，批量只移除成功项。

### 3. 配置失败后，激活项、模型与认证可互相矛盾 · A4

- **实测**　通过 [ProviderHandler](../../src/bridge/handlers/ProviderHandler.ts#L208) 切换到 TOML 有效、认证 JSON 损坏的 Codex 供应商。内存中激活 ID 和 TOML 已切到新值，认证仍为旧值。异常[只写日志](../../src/bridge/handlers/ProviderHandler.ts#L424)，随后继续发送激活项与配置更新。
- **原因**　[Codex 写入](../../src/bridge/services/CodexSettingsStore.ts#L20) 在校验认证前替换 TOML。静态检查中，[共享配置读取](../../src/bridge/services/codemossJsonStore.ts#L10) 与 [Claude 设置同步](../../src/bridge.ts#L2207) 都会在读取异常时继续使用默认对象，后续写入可能覆盖手工设置。
- **验收**　先校验整组输入及现存文件。注入第二次替换失败，验证首个文件、权限和旧激活项。再插入外部编辑，验证保留外部内容、报告冲突且不广播成功。切回 CLI 登录时检查无遗留路由。

### 4. 调试输出可能包含凭据 · 建议随 A4 修复

- **实测**　将假标记分别放入 Claude 的嵌套环境变量和 Codex 的 `authJson`，调用[事件日志入口](../../src/bridge.ts#L534)。两次传给日志通道的内容都保留了标记。未读取真实密钥，未验证外部传播。
- **原因**　按少数键名屏蔽，字符串和解析失败的内容仍会输出预览。字段来源见 [Claude 表单](../../webview/src/components/ProviderDialog.tsx#L442) 和 [Codex 保存入口](../../webview/src/components/settings/hooks/useCodexProviderManagement.ts#L104)。[进程输出](../../src/bridge.ts#L1366) 和[错误日志](../../src/bridge.ts#L1437) 也要检查。
- **验收**　限制日志允许字段。正常、损坏及嵌套输入都使用假密钥断言日志和错误提示不含原文。调试开关分别验证。

## 容易继续积累问题的位置

| 静态证据 | 影响与建议 |
| --- | --- |
| [命令服务](../../src/bridge/services/SlashCommandService.ts#L112)、[发送路径](../../src/bridge.ts#L1179)、[模板应用](../../src/bridge.ts#L252) | 宿主有十个运行时，命令和模板仅建模了两个。第三渠道可能拿到 Claude 命令或错误的模型。A1 同时检查生产者与消费者，不支持时在改会话前退出。 |
| [设置页](../../webview/src/components/settings/index.tsx#L432) 和 [Hook](../../webview/src/components/settings/hooks/useProviderManagement.ts#L164) | 更新已激活的 Claude 供应商时，两份保存实现都先报成功再延时 100 ms 发切换。当前页面实际绑定前者。A4 只保留一份保存流程，按宿主结果更新模型。 |
| [关页移除映射](../../src/bridge.ts#L471)、[回退到活动页](../../src/bridge.ts#L1008)、[新建会话](../../src/bridge.ts#L680) | 迟到的消息可能误投，新建会话也会清空共享状态。A 内新增回执只回发起页，B 再统一处理所有会话的归属。 |
| [daemon 停止](../../ai-bridge/daemon.js#L802)、[Claude 停止](../../ai-bridge/services/claude/persistent-query-service.js#L767)、[旧进程退出](../../src/bridge.ts#L1378) | 任一活跃目标都可能触发全局 Claude 停止。重启时旧进程退出也可能清掉新进程引用。B 用两页异渠道同时运行、旧进程迟到退出验证隔离。 |
| [流式测试](../bridge-streaming-invariant.test.mjs#L10)、[删除测试](../../webview/src/hooks/useSessionManagement.test.ts#L240) | 前者复写生产分支，后者要求无回执也提示成功。增加测试发现范围后，还需让用例经过实际实现并核对最终状态。 |

### 结构基线

按 Git 跟踪的 JS、TS、JSX、TSX 及其模块变体统计，排除 `*.test.*`、`__tests__/` 和 `*.d.ts`。用仓库 TypeScript 解析语法树，空 catch 包含只有注释的块。这些数字帮助选择审查位置，不等同于缺陷数。

| 目录 | 文件 | 超过 800 行 | 显式 any | 空 catch |
| --- | ---: | ---: | ---: | ---: |
| `src/` | 92 | 5 | 397 | 79 |
| `ai-bridge/` | 135 | 7 | 不适用 | 93 |
| `webview/src/` | 444 | 9 | 241 | 84 |

[bridge.ts](../../src/bridge.ts#L1389) 有 2,232 行，单个 `_handleDaemonLine` 占 495 行。[HistoryService.ts](../../src/bridge/services/HistoryService.ts#L413) 有 2,253 行，同时承担列表、读取、存储和删除。下一次修改这些入口时，把业务决策提到可单测的模块，保留必要接线。可沿用[路径校验](../../src/bridge/handlers/codexSkillTogglePath.ts#L13)、[配置合并决策](../../src/bridge/services/claudeSettingsSync.ts#L65)、[审批归属](../../src/bridge/services/PermissionIpcService.ts#L99)和[请求超时清理](../../webview/src/utils/bridge.ts#L190)的做法。

## 自动检查证据

macOS arm64，Node 24.22.0，npm 11.19.1。从 `aca5743` 导出干净副本，较产品基线仅增加原有迁移文档和审计工具。清空继承环境并核对临时 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR、P 和 Q。三处 `npm ci` 与 Webview 预构建均成功。完整命令见 [A1](phases/01-baseline.md#a1--建立能够发现回归的检查入口)。

| 检查 | 本次结果 |
| --- | --- |
| 宿主 `tsc --noEmit --pretty false` | **失败，14 个错误**，含 9 个 TS5097、3 个 TS2339 和 2 个 TS2322 |
| 现有 `npm run test:ext` | 391 通过。只发现 `src/__tests__` |
| 完整宿主和脚本测试 | 399 通过。多出的 8 项包括 3 项子代理、4 项流式、1 项审计测试 |
| ai-bridge | 737 通过，1 项跳过。图片集成测试需要外部 Claude SDK，隔离环境未设置 `CLAUDE_IMAGE_TEST_SDK_PATH` |
| Webview | 151 个测试文件，1,275 项通过，测试类型检查通过 |
| `npm run build` | 成功。Vite 有大分块警告。宿主使用 esbuild，构建成功不能证明宿主类型检查通过 |

检查范围为静态分析、内存实验与现有自动测试。未安装或生成新 VSIX，未验证真实 IDE、账号、CLI、跨平台和多进程竞争。此处记录的是修复前状态，尚未实施 A1–A5。
