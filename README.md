<div align="center">

# CC GUI for VS Code

**English** · [简体中文](./README.zh-CN.md)

[Get started](#get-started) · [Feature tour](#feature-tour) · [Settings and shortcuts](#settings-and-shortcuts) · [Build and test](#build-and-test) · [Changelog](./CHANGELOG.md)

</div>

**CC GUI (CCGUI)** is an open-source VS Code extension for AI coding tools. Send a selection to Claude Code, open a separate tab for Codex to review the tests, and inspect the file diffs in your editor.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/01-hero-en-dark.webp" />
    <img src="./docs/images/illustrations/01-hero-en-light.webp" alt="CC GUI shows three file changes and a passing test run for command search alongside a menu of 11 coding tools" />
  </picture>
</p>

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

## Get started

### Install the preview

The extension requires **VS Code 1.85 or later** and **Node.js 20 or later**. If your project uses an older Node.js version, set `ccGui.nodePath` in VS Code to the absolute path of a newer Node executable. Your project terminal keeps its existing version.

- **Try it offline on macOS.** [Build the VSIX](#build-and-test), then run `npm run try:center`. This opens a separate VS Code window with a sample project, simulated tools and chat history. No sign-in is required. Keep the terminal open during the demo.
- **Already have a VSIX?** In an isolated environment, open the Extensions view, choose **… → Install from VSIX…** and select your file. [Published releases](https://github.com/zhukunpenglinyutong/vscode-cc-gui/releases) may differ from this branch.

When testing real tools, isolate their configuration and history directories too. Switching VS Code profiles alone can leave the same local CLI settings in use.

### Send your first message

1. Click **CC GUI** in the Activity Bar or run **CC GUI: Open CC GUI** from the Command Palette.
2. Use the tool icon at the bottom of the input box to pick a CLI. In the offline demo, choose Claude Code and send `quick` to get a reply or `approve` to try a permission request.
3. With a configured tool, select a function in the editor and choose **Send Selection Reference to CC GUI** from the context menu. Check the file and line range in the draft, then add a question and send it.

> What does this function return for an empty string? Point me to the relevant lines and leave the file unchanged.

### Choose a coding tool

The primary sidebar, secondary sidebar and editor tabs each have their own chat state. Run **CC GUI: New Chat Tab** to start a second task alongside the first. Stopping one task leaves the others running.

| Tool | Where to start |
| --- | --- |
| Claude Code | Check the Claude Code SDK under **Settings → SDK Dependencies**. Choose a sign-in method or provider under **Provider Management → Claude Code**. |
| Codex | CC GUI uses the local Codex CLI and its native threads. Check the installation under **Provider Management → CLI**, then choose a configuration on the Codex tab. |
| Grok CLI, Kimi CLI, OpenCode, PI CLI, OMP CLI | Install and sign in to the tool you want to use, then check detection under **Provider Management → CLI**. |
| DeepSeek Harness, Antigravity CLI, MiniMax Code, ZCode | Check tool status on the same CLI page. Antigravity uses `agy`. ZCode uses the service bundled with its desktop app. |

Models, permission modes and history actions vary by tool. For Claude Code and Codex, you can also choose a provider in the input area for just the current chat.

## Feature tour

Follow a small change to a command palette. Searching for `" OPEN "` should find `Open File` regardless of case or surrounding spaces. A regression test should catch any future change to that behavior.

### Reference code and comment on Markdown

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/02-context-en-dark.webp" />
    <img src="./docs/images/illustrations/02-context-en-light.webp" alt="A draft references lines 12–24 of search.ts and search.test.ts, and a Markdown review pairs a passage with a comment" />
  </picture>
</p>

Select lines 12–24 of `search.ts` and add the selection reference to your draft. Type `@` to find and attach `search.test.ts` so the tool can see the implementation and its tests. You can also send a file path from the Explorer context menu.

In a trusted workspace, select a Markdown passage and choose **Comment on Markdown Selection…**. Enter a comment and choose a chat. The passage, its location and your note stay in the draft until you send it.

### Review a command before it runs

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/03-approval-en-dark.webp" />
    <img src="./docs/images/illustrations/03-approval-en-light.webp" alt="Claude Code permission modes and an approval request for npm test -- search with Allow Once, Always Allow and Deny" />
  </picture>
</p>

Choose **Plan Mode** in Claude Code to review the proposed approach first. When a command needs approval, check the working directory and the full command. Choose **Allow Once** for this test run, or **Deny** if the request is unexpected.

Codex has separate controls for collaboration mode, approval policy and sandbox access. The tool and its current settings determine when you see an approval request.

### Inspect Codex edits

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/04-edits-en-dark.webp" />
    <img src="./docs/images/illustrations/04-edits-en-light.webp" alt="Three passing search tests and the Codex Edits panel with line counts for search.test.ts, search.ts and SearchBox.tsx" />
  </picture>
</p>

Expand a command in chat to read its output. Open **Edits** at the bottom to see the files that changed and how many lines were added or removed. Click a filename to open the source, or use its diff icon to inspect the change.

**You can undo verified Claude and Codex changes.** If later edits conflict or CC GUI cannot verify the origin of a change, it leaves that file intact. Review the diff before deciding what to do next.

### Resume a conversation

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/05-history-en-dark.webp" />
    <img src="./docs/images/illustrations/05-history-en-light.webp" alt="Separate Claude Code and Codex histories with title or ID search, favorites and sessions grouped by date" />
  </picture>
</p>

Select the tool you used previously and open **History** in the chat header. Search by title or session ID, or switch to **Favorites** to see starred conversations.

Load earlier messages in stages or jump to a previous question in a long chat. For handoffs, export supported sessions to Markdown or JSON. Check for private code, paths and credentials before sharing.

### Explore local usage

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/images/illustrations/06-usage-en-dark.webp" />
    <img src="./docs/images/illustrations/06-usage-en-light.webp" alt="Sample usage dashboard showing token shares by source, daily trends, estimated cost and 30-day totals" />
  </picture>
</p>

Open **Settings → Usage Statistics** and choose a date range to compare token shares, daily trends and model rankings. Pause a scan, retry a single source, or export a CSV or an image.

The dashboard reads six local log sources, **Codex, Claude, Antigravity, DSH, Gemini and OpenCode**. Missing logs or model prices affect cost estimates. Check the provider’s bill for actual charges.

## Settings and shortcuts

| Task | How |
| --- | --- |
| Reference selected code | Press `⌘⌥K` on macOS or `Ctrl+Alt+K` on Windows and Linux. |
| Add a diagnostic to a draft | Choose **Fix with CC GUI** from the editor’s quick fixes. Review the prompt before sending. |
| Label parallel tasks | Run **CC GUI: Rename Active Chat Tab** from the Command Palette. |
| Adjust appearance and input | Open **Basic Configuration** for theme, language, fonts, send shortcuts and notifications. |
| Extend a tool | Open Settings for Agents and Hooks. Filter Skills by scope or MCP servers by connection status. Expand a row to preview it, or use the switch on the right to enable or disable it. |

<details>
<summary><strong>Preview limitations and rollback</strong></summary>

This build follows [JetBrains PR #2236 (0.7.4)](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui/pull/2236). Press **Ctrl+K** or **⌘K** in Settings to search. Click a setting’s name to preview it. During a Codex reply, insert a queued message into the running turn. Check the conversation before retrying an unconfirmed insertion.

In **Settings → Behavior**, turn on **Show CodeLens actions on selection** for the current folder to add a reference or question above selected code. This setting defaults to off. Existing overrides and context menu commands still work.

Reopen a saved conversation in the same workspace to restore pending messages and attachments. Review uncertain deliveries individually before retrying. Local backups expire after seven days of inactivity. In Claude chats, use `/btw` to ask a text question in a separate panel with a compatible Claude Agent SDK.

The setup wizard, SCM commit message generation and history deletion are disabled. See [Inspect Codex edits](#inspect-codex-edits) for review and undo limits. Desktop pets and IDEA-specific interfaces are outside this preview.

Keep the previous VSIX and back up settings separately before testing. To roll back, stop tasks in all chats, close the test window and reinstall the previous VSIX in the same isolated profile. Downgrading does not restore settings. Preserve the workspace and native session logs.

</details>

## Build and test

Use a clean checkout on macOS or Linux with **Node.js 24.22.0, npm 11.19.1 and `unzip`**. Run the following commands from the repository root.

```bash
npm ci
npm --prefix ai-bridge ci
npm --prefix webview ci
npm run package:fast
```

| Command | Purpose |
| --- | --- |
| `npm run package:fast` | Build and check the VSIX file list for local use. Skips the full test suite and unpacked runtime verification. |
| `npm run try:center` | On macOS, open an isolated offline demo using the highest-numbered build of the current version. |
| `npm run check` | Run type checks, host and script tests, bridge tests, frontend tests and builds. |
| `npm run package` | Run the full checks, package the extension, then extract it and verify its runtime before release. |

Both packaging commands produce `vscode-cc-gui-<version>.vsix` in the repository root. Repeat builds append `-2`, `-3` and so on to preserve previous packages.

## License and acknowledgements

CC GUI is released under the [MIT License](./LICENSE). This project began as an adaptation of [CC GUI for JetBrains](https://github.com/zhukunpenglinyutong/jetbrains-cc-gui) ([original license](./LICENSE-jetbrains.txt)). The usage dashboard draws on [TokenTracker](https://github.com/mm7894215/TokenTracker).

## Contributors

Thanks to everyone who has helped make CC GUI better.

<a href="https://github.com/zhukunpenglinyutong/vscode-cc-gui/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=zhukunpenglinyutong/vscode-cc-gui" alt="Contributors" />
</a>

## Trademarks

CC GUI is an independent, unofficial project with no affiliation, endorsement or sponsorship from Anthropic, OpenAI, Microsoft or other tool vendors. Claude and Claude Code are trademarks of Anthropic, PBC. Codex, ChatGPT and OpenAI are trademarks of OpenAI. Visual Studio Code and VS Code are trademarks of Microsoft Corporation. Other names and marks belong to their respective owners and appear here to describe compatibility.

## Star History

[![Star History](https://star-history.dera.page/svg?repos=zhukunpenglinyutong/vscode-cc-gui&type=date&legend=top-left)](https://star-history.dera.page/#zhukunpenglinyutong/vscode-cc-gui&type=date&legend=top-left)
