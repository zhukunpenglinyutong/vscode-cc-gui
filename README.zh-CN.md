# CCGUI / CC GUI（Claude、Codex、OpenCode、Kimi...）

[English](./README.md)

**CCGUI**（也称 **CC GUI** / **ccgui**）是 100% 开源的 Claude Code CLI、Codex、OpenCode、Kimi、Grok 等图形界面（VS Code 插件）。

> **非官方。** CC GUI 是独立开源项目，与 Anthropic、OpenAI、Microsoft 及其他第三方工具厂商 **无隶属、背书或赞助关系**。

---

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

---

## 0.7.0 预览版

本次按 JetBrains v0.7 适配独立会话、原生 Codex 线程、历史分页、会话供应商、设置中心及本地统计。暂未开放设置向导、SCM 生成和历史删除。文件撤销仅限可核验的 Codex 改动。桌面宠物与 IDEA 专属界面不在本次范围内。

仅在隔离配置和合成项目中试用。保留旧 VSIX，另行备份配置。回退时先停止各页任务、关闭测试窗口，再在同一测试配置中安装旧包。降级不会还原设置，请勿覆盖工作区和原生历史。参见[0.7.0 差异与验证记录](./scripts/upstream/v0.7-review.md)。

## 构建和自测

在 macOS 或 Linux 的干净副本中使用 Node 24.22.0、npm 11.19.1 和 `unzip`。

```bash
npm ci
npm --prefix ai-bridge ci
npm --prefix webview ci
npm run package
```

- 本地试用时运行 `npm run package:fast`。它构建一次并检查 VSIX 文件清单，跳过全量检查和解包后的运行验证。
- 发布前运行 `npm run package`。它执行完整的类型检查、测试和构建，再解包验证扩展及其运行环境。

两条命令都会在仓库根目录生成 `vscode-cc-gui-<版本号>.vsix`。同一版本重复打包会自动加上 `-2`、`-3` 等序号，保留原文件。

单独运行检查和构建可用 `npm run check`。在 macOS 上运行 `npm run try:center`，可在独立的 VS Code 窗口中测试当前版本序号最大的包。详见[自测指南](./scripts/upstream/verify-settings-center.md)。

---

## 许可证

[MIT](./LICENSE)

---

## 贡献者

感谢所有帮助 CC GUI 变得更好的贡献者。

<a href="https://github.com/zhukunpenglinyutong/vscode-cc-gui/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zhukunpenglinyutong/vscode-cc-gui" alt="Contributors" />
</a>

---

## 致谢与参考

1. 本项目最初源自 [jetbrains-cc-gui](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui) 
2. 「设计 · 使用统计」模块主要参考 [TokenTracker](https://github.com/mm7894215/TokenTracker) 源码。

---

## 商标声明

- **Claude**、**Claude Code** 是 Anthropic, PBC 的商标。
- **Codex**、**ChatGPT**、**OpenAI** 是 OpenAI 的商标。
- **Visual Studio Code**、**VS Code** 是 Microsoft Corporation 的商标。

上述名称仅用于说明本扩展所兼容或集成的第三方产品与技术，**不表示**上述权利人对本项目有任何关联、认可或赞助。

Claude®、Claude Code、Codex、ChatGPT、OpenAI、Visual Studio Code 及相关标识均为其各自权利人的商标。此处仅用于描述互操作性。本项目与上述商标权利人无任何隶属或背书关系。
