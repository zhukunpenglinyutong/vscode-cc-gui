# G+ · VS Code 设置中心

基线 `107cd8c`，上游固定为 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。范围止于 G12。

## 技术方案

恢复上游的齿轮、视图路由、SettingsHeader、SettingsSidebar、折叠规则和基础配置页。VS 入口按需加载各分类，避免上游启动时同时探测 CLI、注册重复回调或隐式写入。对话仍由原 App 控制器持有。绑定替换清理设置页和待处理请求，正常返回保留草稿。宿主沿用 PageChannel、配置事务和每项业务的校验，读写按请求与来源回执。原生文件选择和确认由宿主负责。共享目录补丁按职责登记。

| 单元 | 验收目标 |
| --- | --- |
| G6 | 齿轮进入、分组导航、窄栏、返回与会话保护 |
| G7 | 外观、行为、环境配置持久化和失败处理 |
| G8 | 供应商及依赖管理，区分全局和当前会话 |
| G9 | MCP、技能、代理、提示词及市场能力 |
| G10 | 权限、提示词增强、提交和其他设置 |
| G11 | 整合 G1–G5，移除临时入口 |
| G12 | 隔离回归、独立 VSIX、无界面安装、手测与回退文档 |

## 执行记录

G6–G12 开发及本机无界面验证完成，等待[人工验收](../verify-settings-center.md)。开发分支 `feature/0.2.1`，G1–G5 基线 `107cd8c`，打包源码 `ade9ac58afa2404cf0bfd3cea1bb62f181416a18`。未进入 H，未发布、推送、改正式版本号或标记上游已签收。

### 调用链、职责与失败保护

| 范围 | 决策与写入归属 | 主要回归依据 |
| --- | --- | --- |
| G6、G11 | 上游 ChatHeader 齿轮进入 UIStateContext，AppSettingsOverlay 按 VS 页标识转到 SettingsCenter。复用 Header、Sidebar、useSettingsPageState，保留 14 项顺序及窄栏图标。按 tab 卸载 Suspense，统计离开即停止，切换绑定回聊天。发起页释放时统一撤销 Handler 证据 | preview、usage、settings-center-plus。移除齿轮和导航时原入口断言失败，去掉按 tab 卸载会在延迟加载时漏发 usage_stop |
| G7 | BasicConfigSection 沿用外观、行为、环境分组。页内偏好、宿主持久设置、原生路径分别走原 Hook、BasicSettingsHandler 和 basicSettingsPaths。校验可信工作区与真实路径，外部改动使旧修订失效。通知、字号、消息缩放保持各自的回执 | basic-settings-gplus、basicSettings、interactions。取消后不改原路径，过期回执不改新页面 |
| G8 | 全局 ProviderSettingsHandler 复核配置、授权、脏文档和激活项，ProviderStore 负责事务。敏感值只经宿主原生输入，在原有本机配置中保存。复杂认证不开放普通编辑。CLI 目录通过 catalog 参数合并 Codex 探测，旧接口仍九项，手动更新只限当前渠道。ManagedSdkVersions 校验 npm 包名、稳定版标签和候选列表。ManagedSdkHandler 只允许当前页面快照中的精确版本，使用标准目录 Node/npm 和隔离暂存区，禁脚本与 bin 链接。替换前复核占用、授权、目录身份与完整树指纹 | provider-settings-gplus、cli-routing-f、cliUpdates、managed-sdk-gplus、ManagedSdk。撤回保护会在切换新端点时沿用本机自定义头、OAuth 或密钥助手，三项均已在真实 Handler 复现。取消或冲突保留配置和当前激活项 |
| G9 | EcosystemSettingsHandler 按来源、渠道和范围授予目录修订，确认后重建计划。MCP 拒绝暴露原凭据，项目文件验证边界，技能只管理已发现的声明，删除只用回收站。超出单文件、500 个目录项或 3 MiB 声明总量时写前拒绝 | ecosystem-plus、ecosystem。回退容量检查会出现第 501 项或大文件写入后无法重新列出，测试核对目录和原字节不变 |
| G10 | AdvancedSettingsHandler 绑定来源页和当前项目。Claude 权限仅更新选定一组 allow、ask、deny，确认展示增删规则，保留其他字段。Codex 复用 D 的沙箱决策。增强提示词和提交配置使用独立键，项目提示词保存前复制映射。生成模板本地预览 | advanced-settings-plus、advancedSettings。脏目标、重复键、非普通文件、超限、迟到或写入失败时不显示成功、不覆盖原配置。失败刷新保留草稿 |
| G12 | 根命令沿用原完整检查和拒绝覆盖的打包流程。新启动参数复用 G 全部样本并加代理、技能和提示词。检查器扫描五个异步回执入口，解包后执行真实宿主路由 | settings-center-plus、inspect-vsix、候选补丁回放。干净导出发现外层组件缺少 React 类型路径，已固定到 webview 依赖，未放宽 TS 校验。旧 CLI 入口回归用例仍要求无需进入供应商管理即可检查当前 CLI |

[消息与归属](../v0.7-events.md#设置中心-g-补充协议) · [补丁与撤回规则](../candidate/README.md) · [G1–G5 原记录](07-settings-usage.md#执行记录)

### 自动化证据

使用独立 HOME、USERPROFILE、各渠道根目录、npm 缓存、临时工作区、VS Code 用户数据和扩展目录。以固定 Git 导出及三个锁文件安装的依赖执行 `npm run package:center`。真实 CLI/SDK 版本矩阵仅接本机模拟服务。没有执行 GUI 自动化、外部模型请求或个人配置操作。下列用例有交集，不相加。

| 检查 | 实际结果 |
| --- | --- |
| `npm run check:baseline` | 宿主 544 通过，桥接 748 通过、1 个需显式 SDK 的图像测试跳过，前端 160 文件 1,353 项通过，基线构建通过 |
| `npm run package:center` | 宿主 tsc、宿主与脚本 864 项通过，桥接 2,521 项中 2,492 通过、29 跳过。共享前端脚本 6 项、Vitest 324 文件 4,375 项、VS 模拟 DOM 30 文件 115 项通过。生产与测试类型检查、扩展和 Webview 构建、VSCE 通过。Vite 提示部分分块超过 500 kB，VSCE 提醒包中有 320 个 JavaScript 文件 |
| 桥接条件跳过 | macOS 上 17 个 Windows 专项，MiniMax K12 样本无 reasoning 1 个，未设真实 CLI 9 个及 SDK 2 个。后两类另跑指定路径的矩阵，未把跳过计入通过 |
| 指定路径版本矩阵 | Claude SDK 0.3.182、0.3.311 各 10 项通过。Codex CLI 0.146.0 为 475 通过、1 个 Windows 和 5 个旧版无异步问答跳过。0.163.0 为 480 通过、1 个 Windows 跳过。另跑原生历史与聊天，源码和解包版两版本各 2 项通过，固定上游 codex-hooks-native 用 0.163.0 通过 1 项 |
| 用量 | `node scripts/benchmark-usage.mjs` 合成 100,000 条，初扫 71,388,890 字节，1,390 ms，12,000,000 token。命中缓存 0 字节，2 ms。追加 715 字节，106 ms，12,000,120 token。单机单轮数据。解包版六源另加 100,000 条，在 read 阶段 SIGTERM 中断，重启与再刷新均为 200,298 token |
| 补丁与包 | `node scripts/upstream/candidate/check-patches.mjs` 通过 30 组 151 条路径。Node 24.22.0、20.20.2 对同一包各运行 25 组 133 项通过，无跳过。436 个条目，ZIP 完整性、资源引用、WASM 和 daemon 心跳通过 |
| 无界面安装 | macOS arm64，VS Code CLI 1.147.0，当前和 legacy 模拟各匹配 434 个文件。第三套隔离目录执行 G → G+ → G，逐次核对 425、434、425 个文件与清单。package.json 排除 VS Code 生成的 __metadata 后结构相等，其余逐字节相等。CLI 打印 DEP0169 警告，退出码为 0 |

### 交付与差异

- G+ 在仓库根目录 `ccgui-phase-gplus-preview.vsix`，5,134,250 字节，SHA-256 `dfbf6bfdcbcac903aa59be86fd5a1d6a48243eefd13087d18f2f3d5cdc2f0252`。原 G 包保持原样，本机实测 SHA-256 `a30f97cba19f76b3c0363c26fbe076058a8e322511b5ebed171b563b73aa86b7`，与早期 G 记录的构建摘要不同。本轮降级对照使用此本地文件。
- 共享原版页面结构与组件，平台专属编辑器、社区链接和运行时提示按 VS 能力适配。UI 字体跟随 VS 编辑器，支持选择工作区外的 TTF/OTF，单文件不超过 12 MiB。工作目录只读。无 IDEA 背景图、自动 AI 标题、原始配置编辑、账户邮箱读取和自定义定价弹窗。Markdown 批注只提供已接入的启用开关。
- 当前只开放 Claude、Codex 的增强及提交模型设置、提交附加提示词与本地模板预览。AI 生成命令仍未开放。其他设置只管理历史补全开关。社区链接由用户主动打开。
- MCP 内置模板仅供预览，在线市场走显式外链，离线隐藏。无远程自动安装或运行。Skills 仅一级目录，Claude 用 .disabled，Codex 写本机配置。Agents 为全局，提示词分范围，支持复制，不做自动注入和批量导入。
- SDK 离线只读。写入测试用假 npm 和故障注入。复杂、损坏或含符号链接的 SDK 树不可直接更换。替换使用同一文件系统内两次重命名及失败补偿，进程异常中断可能需要从保留的备份人工恢复。使用新 SDK 需重新加载窗口。
- 命令、19 步手测、逐项预期与回退见 [隔离验收](../verify-settings-center.md)。同版本降级只恢复扩展文件，配置按测试副本或用户选择的备份恢复。真实窗口效果、系统集成及其他操作系统待验。

## G+ 设置页截图复核

上游仍为 JetBrains v0.7。对照上游原始组件和 VS Code 实际挂载路径，本轮修正如下。原 G+ 打包记录只描述当时的预览包。

| 入口 | 控制行为的模块 | 失败保护和回归测试 |
| --- | --- | --- |
| 界面语言 | SettingsStore 按手动语言或 `vscode.env.language` 决定，十种语言的选项标明 VS Code | basic-settings-gplus 检查取消手动选择后两页收到同一语言，basicSettings 检查保存失败不替换原选择 |
| 消息缩放与通知 | NotificationChoices 使用共享 ListboxSelect 和 NotificationSettingsGroup，ChatPreferences 负责保存。只在启用相应通知后显示失焦选项 | interactions 检查保存失败时缩放、开关不变，乱序和过期回执不改变结果 |
| Claude Code SDK | ManagedSdk 只在旧安装及其备份中识别 npm 的 `node_modules/.bin` 相对链接。链接目标必须是同一 node_modules 下已遍历的普通文件，链接文本参与写前复核。新安装的暂存树仍禁用链接 | managed-sdk-gplus 复现旧版把有效链接判为 unsafe，检查越界、断链、目标变化时保留原 SDK。ManagedSdk.test 覆盖检测失败后卡片仍可刷新、没有写入按钮以及过期回执 |
| 临时隐藏 | SettingsCenter 过滤提示词库、增强提示词和 Commit AI。旧入口回到基础配置。BehaviorTab 隐藏未开放的 SCM 生成开关 | usage 和 basicSettings 检查 11 项导航、隐藏的初始页和行为页。编辑器、协议和已有配置保留 |
| 官方交流群 | 复用 CommunitySection 和包内 wxq.png，保留 VS Code 项目、问题反馈和 JetBrains 项目入口 | advancedSettings 检查初次加载不请求外链，点击反馈后才发送对应的链接 |

[手工检查](../verify-settings-center.md)仍需在实际 VS Code 窗口核对原生通知及交互。二维码指向公众号，入群流程另用微信确认。
