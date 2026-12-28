<div align="center">

# CC GUI for VS Code

**简体中文** · [English](./README.md)

[快速开始](#快速开始) · [功能演示](#功能演示) · [设置与快捷键](#设置与快捷键) · [构建与自测](#构建与自测) · [更新日志](./CHANGELOG.md)

</div>

**CC GUI（CCGUI）** 是一款开源的 VS Code 扩展。选中一段代码交给 Claude Code，另开页签让 Codex 检查测试，再回到编辑器逐个查看文件差异。

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/01-hero-zh-dark.webp" />
    <img src="./docs/images/illustrations/01-hero-zh-light.webp" alt="CC GUI 的对话面板显示命令搜索功能的三处文件改动和测试结果，旁边展开了 11 款编程工具的选择菜单" />
  </picture>
</p>

## 赞助商

<table>
<tr>
<td width="210" align="center"><a href="https://hunyuan.tencent.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/sponsors/hunyuan-dark.svg" /><img src="./docs/images/sponsors/hunyuan-light.svg" alt="腾讯混元" width="184" /></picture></a></td>
<td><a href="https://hunyuan.tencent.com/"><b>腾讯混元（Tencent Hunyuan）</b></a>是腾讯自研的大模型，具备强大的中文创作、复杂语境下的逻辑推理和可靠的任务执行能力，覆盖生文、生图、生视频和生 3D 等多模态能力。</td>
</tr>
<tr>
<td width="210" align="center"><a href="https://klingai.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/sponsors/kling-dark.svg" /><img src="./docs/images/sponsors/kling-light.svg" alt="可灵 AI" width="184" /></picture></a></td>
<td><a href="https://klingai.com/"><b>可灵 AI</b></a> 是快手推出的 AI 创意生产力平台，提供原生 4K 视频生成、动作控制、首尾帧、图片生成等 AI 创作能力，助力灵感成真。</td>
</tr>
</table>

> 想出现在这里？赞助合作请联系 [kz298@nau.edu](mailto:kz298@nau.edu?subject=CC%20GUI%20Sponsorship)

## 快速开始

### 安装与试用

扩展要求 **VS Code 1.85 或更高版本**，运行时需要 **Node.js 20 或更高版本**。如果项目使用较旧的 Node.js，可以在 VS Code 设置中把 `ccGui.nodePath` 指向另一个 Node.js 可执行文件的绝对路径，项目终端不受影响。

- **想先看看界面**，在 macOS 上按[构建步骤](#构建与自测)生成 VSIX，再运行 `npm run try:center`。脚本会打开独立的 VS Code 窗口，提供示例项目、离线模拟工具和历史会话，无需登录。试用期间请保持启动终端开启。
- **如果已有 VSIX**，在隔离环境的扩展视图中打开「…」菜单，选择「从 VSIX 安装…」，选中对应文件。[发行记录](https://github.com/zhukunpenglinyutong/vscode-cc-gui/releases)中的版本可能与本分支不同。

使用真实工具时，请单独隔离 CLI 的配置和历史目录。仅切换 VS Code 配置文件仍可能读到本机的 CLI 设置。

### 发出第一条消息

1. 在示例项目中点击活动栏的 **CC GUI** 图标，或在命令面板运行 **CC GUI: 打开 CC GUI**。
2. 点击输入框底部的工具图标，选择当前会话使用的工具。在离线试用窗口中选择 Claude Code，发送 `quick` 可检查回复，发送 `approve` 可体验审批。
3. 使用已配置的真实工具时，选中一个函数，右键选择 **发送选区引用到 CC GUI**。在草稿里检查文件名和行号，再输入问题并发送。

> 这个函数遇到空字符串时会返回什么？请指出对应的代码行，先不要改文件。

### 选择编程工具

主侧栏、辅助侧栏和编辑器聊天页签分别保存会话状态。运行 **CC GUI: 新建聊天页签** 可以并排处理另一个任务。停止一个页签里的任务，其他页签可以继续运行。

| 工具 | 从哪里开始 |
| --- | --- |
| Claude Code | 在「设置 → SDK 依赖」检查 Claude Code SDK，再到「供应商管理 → Claude Code」选择登录方式或供应商。 |
| Codex | 使用本机 Codex CLI 和原生线程。在「供应商管理 → CLI」检查安装状态，再到 Codex 页选择配置。 |
| Grok CLI、Kimi CLI、OpenCode、PI CLI、OMP CLI | 在各自的环境中完成安装和登录，再到「供应商管理 → CLI」检查识别结果。 |
| DeepSeek Harness、Antigravity CLI、MiniMax Code、ZCode | 在同一页检查工具状态。Antigravity 使用 `agy`，ZCode 使用桌面应用内的服务。 |

各工具支持的模型、权限模式和历史操作有所不同，以当前会话的菜单为准。Claude Code 和 Codex 还可以在输入区为单个会话选择供应商，其他会话继续使用各自的配置。

## 功能演示

假设你在改进命令面板的搜索功能。输入 `" OPEN "` 时也应该找到 `Open File`。下面演示怎样把相关代码交给 AI，检查它能否处理大小写和首尾空格，再核对回归测试。

### 引用代码和批注 Markdown

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/02-context-zh-dark.webp" />
    <img src="./docs/images/illustrations/02-context-zh-light.webp" alt="输入框引用 search.ts 第 12 至 24 行和 search.test.ts，Markdown 草稿中显示原文和批注意见" />
  </picture>
</p>

选中 `search.ts` 第 12 至 24 行，把选区引用加入草稿。再输入 `@`，搜索并选中 `search.test.ts`，就能让工具同时看到实现和测试。也可以在资源管理器里右键发送文件路径。

在受信任的工作区中，选中 Markdown 原文，右键选择 **批注 Markdown 选区…**，写下意见并选择目标会话。原文、位置和批注会进入草稿，确认后再手动发送。

### 审批命令

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/03-approval-zh-dark.webp" />
    <img src="./docs/images/illustrations/03-approval-zh-light.webp" alt="Claude Code 的权限模式菜单和 npm test -- search 的执行请求，提供允许一次、总是允许和拒绝三个选项" />
  </picture>
</p>

如果想先看方案，可以在 Claude Code 的权限菜单选择**规划模式**。收到执行请求时，先检查工作目录和完整命令。图中只需要跑一次搜索测试，选择**允许一次**即可。对不符合预期的请求，可以直接**拒绝**。

Codex 可分别设置协作模式、审批策略和沙箱范围。是否弹出审批取决于所用工具和当前权限设置。

### 检查 Codex 的改动

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/04-edits-zh-dark.webp" />
    <img src="./docs/images/illustrations/04-edits-zh-light.webp" alt="搜索测试的三个用例全部通过，Codex 编辑面板列出 search.test.ts、search.ts 和 SearchBox.tsx 的增删行数" />
  </picture>
</p>

展开对话里的命令，查看实际输出。再点底部的**编辑**，核对改动文件和增删行数。点击文件名打开源码，点击差异图标逐个检查修改。

**支持撤销可核验的 Claude 和 Codex 改动。** 如果文件已被继续编辑，或无法确认改动归属，扩展会保留冲突文件。请先查看差异，再决定如何处理。

### 找回历史会话

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/05-history-zh-dark.webp" />
    <img src="./docs/images/illustrations/05-history-zh-light.webp" alt="Claude Code 和 Codex 各自的历史列表，包含标题或 ID 搜索、收藏筛选和按日期分组的会话" />
  </picture>
</p>

选回当时使用的工具，点击聊天标题栏的**历史会话**。输入标题或会话 ID 搜索，也可以切到**收藏**，找到加过星标的讨论。

长会话可以分段加载，借助提问目录定位早先的讨论。需要交接时，可将支持导出的会话另存为 Markdown 或 JSON。分享前请检查内容中是否有私有代码、路径或凭据。

### 查看本地用量

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/06-usage-zh-dark.webp" />
    <img src="./docs/images/illustrations/06-usage-zh-light.webp" alt="本地使用统计示例，按来源展示 Token 占比、每日趋势、预估费用和近 30 天用量" />
  </picture>
</p>

打开 **设置 → 使用统计**，选择时间范围，查看各工具的 Token 占比、每日趋势和模型排行。可以暂停扫描、重试单个来源，或导出 CSV 和图片。

统计读取 **Codex、Claude、Antigravity、DSH、Gemini 和 OpenCode** 六种本地日志。缺失的日志或模型单价会影响估算，实际费用以服务商账单为准。

## 设置与快捷键

| 想做什么 | 操作 |
| --- | --- |
| 引用选中的代码 | macOS 按 `⌘⌥K`，Windows 或 Linux 按 `Ctrl+Alt+K` |
| 把编辑器诊断带进草稿 | 在编辑器的快速修复菜单中选择 **Fix with CC GUI**，发送前先检查内容 |
| 区分并行任务 | 在命令面板运行 **CC GUI: 重命名当前聊天页签** |
| 调整显示和输入 | 在「基础配置」中设置主题、界面语言、字体、发送快捷键和通知 |
| 扩展工具能力 | 在设置中查看 Agents 和 Hooks。按范围筛选 Skills，按连接状态筛选 MCP 服务器，展开条目可预览，右侧开关控制启停 |

<details>
<summary><strong>预览版限制与回退</strong></summary>

本版同步自 [JetBrains PR #2236 (0.7.4)](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/pull/2236)。在设置中按 **Ctrl+K** 或 **⌘K** 搜索，点击设置项名称可预览效果。Codex 回复时，可将排队消息插入当前回合。送达状态未确认时，请先核对对话再重试。

在「设置 → 行为」中打开「选中代码时显示 CodeLens 操作」，即可在当前文件夹的选区上方添加引用或提问。此选项默认关闭，已有的显式设置和右键菜单命令仍然有效。

在同一工作区重新打开已保存的会话，可以恢复排队消息和附件。发送状态不明的消息需要逐条确认重试。未活动的本地备份保留七天。使用支持旁问的 Claude Agent SDK 时，可通过 `/btw` 在独立面板里提问。

设置向导、源代码管理面板生成提交信息、历史删除暂未开放。文件评审和撤销范围见[检查 Codex 的改动](#检查-codex-的改动)。桌面宠物和 IDEA 专属界面未移植。

试用前保留旧 VSIX，另行备份配置。回退时先停止各页任务、关闭测试窗口，再在同一隔离配置中安装旧包。降级不会还原设置，请勿覆盖工作区或原生会话记录。

</details>

## 构建与自测

在 macOS 或 Linux 的干净副本中，使用 **Node.js 24.22.0、npm 11.19.1 和 `unzip`**。从仓库根目录运行以下命令。

```bash
npm ci
npm --prefix ai-bridge ci
npm --prefix webview ci
npm run package:fast
```

| 命令 | 用途 |
| --- | --- |
| `npm run package:fast` | 本地试用。构建并检查 VSIX 文件清单，跳过全量测试和解包运行验证。 |
| `npm run try:center` | macOS 上启动隔离的离线试用窗口，使用当前版本序号最大的 VSIX。 |
| `npm run check` | 运行类型检查、宿主与脚本测试、桥接测试、前端测试和构建。 |
| `npm run package` | 发布前运行完整检查，打包后解包验证扩展与运行环境。 |

两个打包命令均在仓库根目录生成 `vscode-cc-gui-<版本号>.vsix`。同版本再次打包会追加 `-2`、`-3` 等序号，保留之前的文件。

## 许可与致谢

本项目采用 [MIT 许可证](./LICENSE)，最初改编自 [JetBrains 版 CC GUI](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui)（[原项目许可](./LICENSE-jetbrains.txt)）。使用统计模块参考了 [TokenTracker](https://github.com/mm7894215/TokenTracker)。

## 贡献者

感谢所有帮助 CC GUI 变得更好的贡献者。

<a href="https://github.com/zhukunpenglinyutong/vscode-cc-gui/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zhukunpenglinyutong/vscode-cc-gui" alt="Contributors" />
</a>

## 商标声明

CC GUI 是独立的非官方开源项目，与 Anthropic、OpenAI、Microsoft 及其他工具厂商无隶属、背书或赞助关系。Claude 和 Claude Code 是 Anthropic, PBC 的商标，Codex、ChatGPT 和 OpenAI 是 OpenAI 的商标，Visual Studio Code 和 VS Code 是 Microsoft Corporation 的商标。其他名称和标识归各自权利人所有，仅用于说明兼容性。
