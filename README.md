# CCGUI / CC GUI (Claude, Codex, OpenCode, Kimi...)

[中文](./README.zh-CN.md)

**CCGUI** (also known as **CC GUI** / **ccgui**) is a 100% open-source GUI for Claude Code CLI, Codex, OpenCode, Kimi, Grok, and more — shipped as a VS Code extension.

> **Unofficial.** CC GUI is an independent open-source project and is **not affiliated with, endorsed by, or sponsored by** Anthropic, OpenAI, Microsoft, or other third-party tool vendors.

---

## Sponsors

<table>
<tr>
<td width="210" align="center"><a href="https://hunyuan.tencent.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/sponsors/hunyuan-dark.svg" /><img src="./docs/images/sponsors/hunyuan-light.svg" alt="Tencent Hunyuan" width="184" /></picture></a></td>
<td><a href="https://hunyuan.tencent.com/"><b>Tencent Hunyuan</b></a> is Tencent's in-house family of large models, with strong Chinese writing, reasoning over complex context and reliable task execution, covering text, image, video and 3D generation.</td>
</tr>
<tr>
<td width="210" align="center"><a href="https://klingai.com/"><picture><source media="(prefers-color-scheme: dark)" srcset="./docs/images/sponsors/kling-dark.svg" /><img src="./docs/images/sponsors/kling-light.svg" alt="Kling AI" width="184" /></picture></a></td>
<td><a href="https://klingai.com/"><b>Kling AI</b></a> is Kuaishou's AI creative platform, offering native 4K video generation, motion control, start and end frame control, image generation and more.</td>
</tr>
</table>

> Want to appear here? For sponsorship, contact [kz298@nau.edu](mailto:kz298@nau.edu?subject=CC%20GUI%20Sponsorship)

---

## 0.2.1 preview

This candidate adapts JetBrains v0.7 for VS Code. It adds independent chat tabs, native Codex threads, paged history, per-chat providers and a settings center with local usage statistics. The setup wizard, SCM generation, legacy history deletion and file undo remain disabled. Desktop pets and IDEA-specific UI are out of scope.

Use a disposable profile with synthetic projects. Keep the previous VSIX and back up settings separately. To roll back, stop all chats, close the test window and reinstall the previous VSIX in the same test profile. Downgrading does not restore settings. Never overwrite the workspace or native session logs. See the [acceptance report](./scripts/upstream/verify-release.md) for tested environments and gaps.

## Build and Package the VSIX

Run these commands in a clean checkout with Node 24.22.0, npm 11.19.1 and `unzip` on macOS or Linux.

```bash
npm ci
npm --prefix ai-bridge ci
npm --prefix webview ci
npm run package
```

- For local testing, run `npm run package:fast`. It builds once and checks the VSIX file list, skipping the full test suite and runtime verification.
- Before release, run `npm run package`. It runs the full type checks, tests and build, then extracts the VSIX to verify the packaged extension and its runtime.

Both commands save `vscode-cc-gui-<version>.vsix` in the repository root. Repeat builds of the same version add `-2`, `-3`, and so on to preserve previous packages. Use `npm run check` for verification without packaging.

On macOS, `npm run try:center` installs the latest build of the current version in a new VS Code profile with temporary CLI settings and sample projects. See the [test guide](./scripts/upstream/verify-settings-center.md) for details.

---

## License

[MIT](./LICENSE)

---

## Contributors

Thanks to everyone who has helped make CC GUI better.

<a href="https://github.com/zhukunpenglinyutong/vscode-cc-gui/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zhukunpenglinyutong/vscode-cc-gui" alt="Contributors" />
</a>

---

## Acknowledgements

1. This project was originally adapted from [jetbrains-cc-gui](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui)
2. The Design · Usage Statistics module is largely based on the [TokenTracker](https://github.com/mm7894215/TokenTracker) source code.

---

## Trademarks

- **Claude** and **Claude Code** are trademarks of Anthropic, PBC.
- **Codex**, **ChatGPT**, and **OpenAI** are trademarks of OpenAI.
- **Visual Studio Code** and **VS Code** are trademarks of Microsoft Corporation.

These names are used solely to describe third-party products and technologies that this extension is compatible with or integrates. They do **not** imply any affiliation, endorsement, or sponsorship by the respective rights holders.

Claude®, Claude Code, Codex, ChatGPT, OpenAI, Visual Studio Code, and related marks are trademarks of their respective owners. They are used here only to describe interoperability. This project is not affiliated with or endorsed by those trademark owners.

---

## Star History

[![Star History](https://star-history.dera.page/svg?repos=zhukunpenglinyutong/vscode-cc-gui&type=date&legend=top-left)](https://star-history.dera.page/#zhukunpenglinyutong/vscode-cc-gui&type=date&legend=top-left)
