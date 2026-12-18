# H · 0.2.1 候选验收

2026-12-17 · **仅供隔离预览**。macOS 与容器内的 Linux 桌面已通过安装、冷启动和双页测试。Windows、远程扩展宿主、部分系统交互和真实账户尚未验收。未推送工作流，未打标签或发布。[来源记录](candidate/source.json) 的 lastVerified 和 lastPublished 均为 null。

## 可以试用的范围

主侧栏、辅助侧栏和编辑器页独立管理会话。Claude 支持在有能力的版本内插入指令，Codex 使用原生 CLI。可用历史分页、会话供应商、快捷设置和设置中心。IDEA 背景及 JCEF 重绘不适用于 VS Code，宠物未纳入。设置向导和 SCM 生成禁用。模板限 Claude。旧批量删除、通用撤销、旧统计服务、原始配置编辑及旧导出协议不开放。新协议可用范围见[协议去向](contracts.md)、[设置中心差异](phases/07b-settings-center.md#交付与差异)。

| 证据 | 来源 |
| --- | --- |
| [A 数据保护](verify-baseline.md) 与 [B 会话](verify-sessions.md) | `c19d68a`、`95e2d43`。本次独立重建，宿主、桥接、前端分别通过 470 / 738 / 1298 和 544 / 748 / 1353，桥接各跳过 1 项 |
| [C Claude](verify-claude-preview.md)、[D Codex](verify-codex.md)、[E 历史](verify-history-chat.md) | 阶段记录 `1b46f08`、`4ac60ee`、`3307eca`。当前候选重跑流式、审批、归属、原生历史及恢复测试 |
| [F 渠道](verify-cli-providers.md)、[G 设置与用量](verify-settings-usage.md)、[G+ 设置中心](verify-settings-center.md) | 阶段记录 `955d58d`、`107cd8c`、`0736b35`。本次重跑隔离模拟、配置写入及回执测试 |
| H | VS 运行时代码 `a72c1a66ba1e4344aead4fd7f5e59a89dcd49b85` 加本地 H 清单、版本及文档。包含工作区切换失败提示。上游固定为 v0.7 的 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。干净导入点 `25c7d52`，[适配清单](candidate/patches.json) 34 组 184 条路径通过实际回放 |

## 制品和回退依据

下表对应当次本地字节。重建的 ZIP 时间戳可能不同。原 0.2.0 由 Git 标签 `38d6337` 独立重建，只借用 A 的 README 打包处理。与工作区内其他同版本预览包分开辨认。

| 制品 | 字节 | SHA-256 |
| --- | ---: | --- |
| `vscode-cc-gui-0.2.1.vsix` | 5141159 | `68805f7311d8c1c10c6813041b58045a1886442fcf8322ef91ec79ef00f9556b` |
| `ccgui-repair.vsix` 回退对照 | 4118492 | `7165bdc8a010634c664feaa6d65cf0abcc313c13d9861e8a8291cc8eba4f9ee4` |
| `vscode-0.2.0.vsix` 隔离重建对照 | 4101165 | `c1df8a7ec6c714e4c53f2e2481ca2f91e079251e90f83dfc590bb0f66b131b1e` |

锁文件 SHA-256 分别为根目录 `11272823079ce6bae25cb1e21e10840ce04f455e38c8e6e3881cfeb1df5195d2`、ai-bridge `37a889d2af576ab19db249895bbad9839c72d2c115482a9a188c11ee5ebfe68d`、webview `95022426de4dc7e2c3b60d4f67dcd1be8fc4499737166e476b352285291d1a0e`。本轮只调整了扩展版本，未升级依赖。

## 验证结果

在独立副本用临时 HOME、合成项目和无账户凭据的环境运行。Node 24.22.0、npm 11.19.1，三处空依赖安装。完整 `npm run package` 退出 0。根类型检查、两套前端类型检查、宿主构建和 Webview 构建通过。

| 检查 | 结果与边界 |
| --- | --- |
| 宿主及脚本 | 888 通过，含页面协议、配置冲突、跨项目、部分失败、失效回执和跟版工具 |
| 桥接 | 2494 通过，29 跳过。17 个 Windows 专项、1 个 MiniMax K12 样本缺 reasoning、9 个需指定原生 CLI、2 个需指定 SDK。后两组另跑，未把跳过算作通过 |
| 前端 | 共享前端 4375 通过，VS 适配 137 通过。Chromium 检查欢迎页、选择器、菜单及滚动条，四个视口共 12 通过 |
| 包内 | 436 个条目。检查入口、动态分块、字体、内联 Worker、设置回执、WASM、价格与许可、模块解析和 daemon 心跳。外部 Node 20.20.2 与 24.22.0 各 26 组 143 通过，无跳过。相同 DSH 样本在 Node 20 返回缺少 Zstd 的提示，保留旧版 10 个输入词元。Node 24 读取新版 20 个输入词元。两个源文件内容均未变 |
| Claude | 真实 SDK 0.3.182、0.3.311 配回环 API，各 10 通过。覆盖命令、附件与上下文。桌面发消息用合成 SDK |
| Codex | 官方 CLI 0.146.0 通过 7 项，5 个新版异步问答按条件跳过。0.163.0 通过 12 项。独立 HOME 测原生目录、历史、权限、供应商及问答 |
| 其他渠道 | Grok、ZCode、Kimi、OpenCode、Pi、OMP、DSH、MiniMax、Antigravity 均为进程或回环夹具，详见 [F 逐渠道专项](verify-cli-providers.md#逐渠道专项)。全部渠道均未用真实账户联调 |
| 消息清点 | 两份历史审计 JSON 与记录的 SHA-256 相同。原 186 同名、107 上游独有、27 VS 独有逐名核对。现为 202 / 91 / 29。受限或替代的旧入口用真实 BridgeServer 核对拒绝、单次回执及无写入。计数不代表行为等价 |
| 工作流 | [候选检查](../../.github/workflows/verify.yml) 和 [跟版](../../.github/workflows/upstream.yml) 已用 actionlint 1.7.12 检查。未触发远程运行 |

### 真实扩展宿主

| 环境 | VS Code 1.85.0，内置 Node 18.15.0 | VS Code 1.151.0，内置 Node 24.22.3 |
| --- | --- | --- |
| macOS arm64 | 候选通过。原 0.2.0 激活失败，详见下文 | 0.2.0 → A → H → A 通过，另跑双页交互。当前与 legacy 两种试用配置均安装成功 |
| Linux arm64，Debian 容器和 Xvfb | 候选通过 | 同一升级、回退及双页交互通过。只挂载 VS Code、VSIX、测试驱动与依赖，未挂载产品源目录。容器断网、非 root，测试副本的 Electron 启动增加了容器专用的 --no-sandbox |
| Windows、WSL、SSH、Dev Containers | 未测 | 未测。容器内本地桌面不覆盖 VS Code 远程连接 |

每步核对已安装入口、Webview HTML 和 daemon 摘要，确认实际激活的是隔离扩展目录中的版本。旧包 13 条命令、候选 15 条命令均可枚举。候选检查主辅侧栏聚焦、选区、文件路径、Quick Fix 命令和编辑器新页。SCM 和向导按禁用项检查。当次 CLI 打印 DEP0169 警告，未影响退出码。

每次安装和冷启动后比较同一配置内的 8 个样本，包括两项目同名历史和引用历史、工作文件、中文带空格的草稿文件、供应商配置、Claude 和 Codex 设置。内容均保持不变。稳定版双页实测还覆盖输入草稿、11 项设置导航、MCP 懒加载、返回保留草稿、一边持续输出时另一边回复、只停止指定页面。跨版本恢复未发送的 Webview 内存草稿仍待验。

### Linux 桌面补测

在断网的 Xvfb 容器里用临时测试驱动补测以下步骤。常规 CI 的双页脚本只覆盖上段基础操作。为避免修改个人剪贴板，复制测试仅在虚拟桌面运行。

1. VS Code 1.85 和稳定版分别保存 Claude 模板 H-Tpl、从模板开页、重命名为 H-Test，核对新页标题。选择 `草稿 draft.md` 第一行，复制引用，核对完整路径和 `#L1`。添加批注，选定聊天后导出 Markdown，检查新文件包含原选区、相对路径与批注。隐藏、打开侧栏并切换浅色主题，聊天页同步。最低版的鼠标测试遇到嵌套 iframe 拦截，设置导航和停止改用键盘通过。
2. 稳定版在同一工作区打开 P、Q 两个目录，只在 P 打开聊天。在 P 导出上一步的批注，Q 不出现导出文件。选择 Q 的同名文件写第二条批注，宿主返回 false，未投递给 P。两份源文件、两项目历史等 9 个原始样本摘要不变。
3. 稳定版在一页设置中切换简体中文、English、Follow VS Code，核对另一页设置按钮随语言变化。连续切换偶有配置冲突提示，界面保留原选项。另在保存前主动切换 VS Code 主题，确认旧页面提示冲突，刷新后重选 Follow VS Code 成功。尚未确定首次偶发冲突的来源。另在一页发 `approve ask`，确认另一页无问答框，执行 Reload Webviews。恢复后只有一个问答框，提交选项后收到“已回答”。

**最低版回退限制**。macOS 上原版在激活时访问不存在的 onDidStartTerminalShellExecution。A 包保留相同调用。候选已按能力检查，最低版可以激活。旧包回退在本次通过的稳定版环境中验证，不能将 1.85 视为可用的旧包回退环境。

## 复验与回退

在独立、干净且含完整历史的副本中执行。已有包时跳过对应的打包步骤，避免重用旧包名或覆盖原件。桌面检查传入应用可执行文件。macOS 1.85 的文件名为 Electron，最低版只传候选包。

```sh
npm ci
npm --prefix ai-bridge ci
npm --prefix webview ci
node scripts/upstream/candidate/check-patches.mjs
npm run check:baseline
npm run package
npm run package:previous
npm run package:repair
app="/Applications/Visual Studio Code.app/Contents/MacOS/Code"
npm run test:desktop -- "$app" vscode-cc-gui-0.2.1.vsix vscode-0.2.0.vsix ccgui-repair.vsix
CCGUI_DESKTOP_UI=1 npm run test:desktop -- "$app" vscode-cc-gui-0.2.1.vsix
```

1. 在 macOS 用 `npm run try:center` 启动全新隔离配置，按 [设置中心验收](verify-settings-center.md) 检查。个人窗口不得混用。发现串页、误授权、重复发送、配置丢失或历史异常，立即暂停分发。
2. 停止各页任务，保留需要的草稿，关闭测试窗口。用 `npm run try:repair` 在另一套隔离配置对照。要复验同目录降级，用上方四步自动安装流程。测试驱动结束后删除自己的临时目录。
3. 安装旧包只替换扩展文件。若要恢复设置，先确认外部更改并逐项对照测试副本或用户选择的备份。禁止覆盖整个工作区、CLI 原生日志或未保存编辑。

### 仍需验收

- Windows 实机复跑安装、双页和升级回退。检查 .cmd、多行参数、中文及空格路径、终止后的子进程与失败日志。工作流已配置两档版本和启动器专项。
- 分别在 WSL、SSH、Dev Containers 确认扩展、CLI、HOME、文件和链接的实际归属。多根工作区只验了本地批注和导出隔离。未确认前不做真实写入实验。
- 在隔离窗口补验系统原生拖放、保存对话框、通知、长对话、跨版本草稿、不同系统的剪贴板与辅助功能。复核连续切换语言时的冲突提示。参见 [A–G+ 步骤](README.md#执行文档)。没有把未跑的手工步骤标为通过。

## 下一版预演与回归定位

按[只读跟版步骤](sync.md#h-只读跟版)比对 65 条公开 Release 与 65 个标签，无改指、分叉或缺失。当前尚无已验收 SHA，用固定 v0.7 快照演练。0.5.6 和 v0.6.9 到目标分别得到新增 / 移除 / Java 路径 73 / 9 / 350 和 13 / 4 / 84。

- 目标 `768d91f6e379ffccdf7acd849314568cbff7574c` 没有新增声明，仍提示复查 2 条 Java 路径。候选补丁通过 git apply --check。相同输入第二次返回 existing。
- 开发提交 `5b715868c190e97fe4ee128f346bde31b4db3e08` 有 12 条 Java 路径和 3 条新增声明。10 个文件冲突，仅生成报告，退出 1。未合并该提交。
- BridgeServer、各 Handler 和 PageChannel 决定请求归属。撤去拒收保护会使 contracts.test.mjs 的旧协议用例失败。撤去适配登记会使 check-patches.mjs 的路径或树校验失败。
- watch.mjs 判断标签变化，sync-candidate.mjs 在独立索引回放。撤去索引隔离、冲突拦截或文件摘要校验会使 sync-candidate.test.mjs 失败。异常时保留两端工作树和外部修改，不写验收或发布基准。
- 统计扫描由 runtime/usage/scan.mjs 选择最新的可读版本。若缺少解压能力时丢弃旧数据、静默返回空结果，或重复计算两个版本，包内 packaged-usage.mjs 会失败。
