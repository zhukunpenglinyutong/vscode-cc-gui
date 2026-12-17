# 第六阶段 F 隔离人工验收

[执行与自动化证据](phases/06-cli-providers.md#执行记录) · [十项消息](v0.7-events.md#f-预览协议实测范围) · [E 回归与回退](verify-history-chat.md)

**所有真实界面步骤均待人工执行。** 本轮开发只运行代码、模拟 DOM、进程协议、命令行安装和解包检查。人工验收请记录操作编号、当前渠道、窗口、模型和可见现象，尤其留意加载指示、中文输入、队列、审批弹窗与图片。

## 打包与启动

在 macOS 仓库根目录，使用 Node 24、npm、Git 和已安装的 VS Code。已有 F 包，直接用第一条。第二条另开一套临时用户目录，模拟旧能力。每次只信任生成的 P。

```sh
npm run try:cli
npm run try:cli -- --legacy
```

只做无界面安装可在上面两条的参数里加入 `--install-only`。默认路径为 /Applications/Visual Studio Code.app/Contents/Resources/app/bin/code，可用 `npm run try:cli -- --code "/其他绝对路径/bin/code"` 选择本机版本。只安装时不启动 DSH 服务。

要重建，可在独立的干净导出执行下列命令。固定实现提交为 `6398e7c`。打包拒绝覆盖同名文件，启动器只读标准包名。如需另存用 `npm run package:preview -- ccgui-f-review.vsix`。

```sh
npm ci --no-audit --no-fund
npm --prefix webview ci --no-audit --no-fund
npm --prefix ai-bridge ci --no-audit --no-fund
npm run package:cli
```

1. 记下终端打印的 `CCGUI test profile` 随机目录，下称 T。核对工作区是 T/P，内有 one.js、two.js、three.js、review.md、one.png 和 two.png。T/Q 是无关工作区，P-worktree 是合成的同仓工作树。不要在个人窗口直接安装来做离线测试，勿登录、导入账号、升级依赖或打开真实项目。看到个人历史或私有路径立即关闭测试窗口。
2. 启动器构造独立 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR、渠道根目录、临时目录、用户数据和扩展目录，使用内存凭据。Claude 用假 SDK，Codex 用 T/home/codex，其余九个用 T/home/offline cli 中的进程。DSH 只连临时的 127.0.0.1 端口。**保留启动终端直至窗口关闭**，中途关终端会断开 DSH。
3. 主侧栏记为甲，辅助侧栏为乙。通过命令面板「CC GUI · 新建聊天页签」打开丙。甲选 Claude，乙选 Codex，分别输入不同草稿。丙打开渠道菜单，预期可选择 Claude、Codex、Grok、ZCode、Kimi、OpenCode、Pi、OMP、DSH、MiniMax 和 Antigravity。渠道状态以宿主切换回执为准。窗口窄时先拉宽。
4. 下面九行各走一次通用流程。丙选目标渠道，选择可用模型或默认项，发送两行文字并附 T/P/one.png，检查仅有本页回应。第二轮发 `hold`，待输出后停止，乙发 `quick` 应正常应答。丙再发 `quick`，用命令面板重载 Webview，再发一条。确认会话短号、模型、输入和审批属于本页。打开历史，选择对应的 phase-f 样本并续聊，查看工具、思考及历史图片时以样本已有内容为准。
5. 模拟器提供固定样本和合成响应，不会把每次聊天写成真实供应商的历史库。请用既有样本验历史，用当前页短号和 T/home/fixture.jsonl 里的合成事件验续聊。DSH 模拟预设冲突，不能在这套外部共享主机上演示实际加载插件。模型目录和额度仅提供有限样例，不能据此确认真实供应商或价格。

## 逐渠道专项

| 编号与模拟版本 | 操作 | 预期 |
| --- | --- | --- |
| 6 · Grok 1.0.1 | 发 `ask`，选 Yes。再发 `approve`，重载一次后拒绝。开额度面板 | 同一问题只答一次，拒绝后结束。订阅示例 27% 与轮次用量分开。其他页面无弹窗 |
| 7 · ZCode 0.18.0 | 从历史打开 phase-f ZCode。发 `auth-fail`，再发 `online` 和 `approve`，拒绝工具 | 失败停止等待，可手动重试。线程及 sample 模型正确，不出现 late-frame 或上轮结束覆盖本轮 |
| 8 · Kimi 1.8.0 | 打开 phase-f Kimi，展开思考及 read 结果 | 标题和目录匹配，消息按 wire 原序，能看到 offline result |
| 9 · OpenCode 1.18.32 | 打开 SQLite 与 JSON 两条历史，回到列表刷新 | 同 ID 仅一项，旧 JSON 可读，SQLite 展示思考和工具。缺少 SQLite 能力时仍可读独立旧 JSON |
| 10 · Pi 0.71.0 | 选择标题含 older 的历史，续发。再开 recent 比较 | 继续指定的 older ID，recent 的内容不变。独立页发 `crash`，只结束该页，确认附件和输入可手动重试，其他页继续 |
| 11 · OMP 15.0.1 | 甲、丙各开 OMP。甲发 `form`，Name 填 offline，City 填 Boston，提交。将甲的审批改为始终询问并重载，查看 offline/sample 的额度 | 两字段按 id 回传，审批选择只在甲生效。角色和权限独立，额度示例 37%。默认模式沿用 OMP 自身配置 |
| 12 · DSH 0.1.0 | 甲、丙分别发 `hold`，只停甲。甲改为 code 预设后重载，尝试发送，再选无预设重试。最后停丙 | 只取消指定会话，丙持续运行。code 选项恢复，但不匹配外部主机时拒发。没有隐式关机或改用别的预设，恢复无预设可继续 |
| 13 · MiniMax 0.7.5 | 正常窗口用 mcode，legacy 窗口用 minimax，各发中文多行和图片，打开 phase-f MiniMax | 两个命令名都可发送。具备 SQLite 时能从 v2 索引恢复消息、思考及工具 |
| 14 · Antigravity 1.5.0 | 选择 Auto，打开模型配置里的独立沙箱和空闲分钟。设 1 后回车，重开确认。发 `agent`，查看额度，再切默认模式发 `approve` 并拒绝 | 子代理 invoke_subagent 和结果可见，示例剩余 42%。权限和沙箱独立，历史有 thinking，其他页不受影响 |
| 15 · Antigravity 旧版与失败 | 在 legacy 窗口先保留 Claude 草稿再选 Antigravity。正常窗口在 `hold` 中尝试切换沙箱或修改分钟，待结束后重新选择 | 1.1.14 明确提示升级至至少 1.1.15，原页不变。运行中禁用或拒绝改动。沙箱重启失败的无回落验证见 cli-runtime-agy-f，普通 Gemini CLI 冒充见 cli-routing-f |
| 16 · 静默检测 | 正常窗口关闭沙箱并选默认，空闲分钟设 1 后发 `hold`，在无其他活动时等候。之后设 0，再发 `hold` 并手动停止 | 1 分钟按桥接静默检测结束等待，真实活动可能续期。0 关闭该检测，不能用此判断常驻进程永久存活。最后改回 30 |

## 版本、失败保护和回退

17. 甲选 Codex，打开聊天偏好中的 CLI 更新，手动检查。正常窗口呈现模拟 0.163.0 至 0.177.4 的可用更新。当前目录不受 Homebrew 管理，只能看说明或复制提示。切勿执行复制的命令。关闭自动检查，手动检查仍可用。
18. 打开更多操作，先选推迟 24 小时，重载检查自动提示受抑制。另开新测试窗口选择跳过该版本，重载后相同版本不应自动提示。拒绝确认、等待活动轮、下载中新增一轮、路径替换、安装器失败和版本未变由 cli-updates-f 使用假安装器覆盖。此环境无法触发真实安装。
19. 甲选 Claude 发 `approve ask`，乙选 Codex 发 `hold`，丙保持任一 CLI 页。停止乙、拒绝甲，检查丙草稿。按 [E 自测](verify-history-chat.md) 对照 72 轮历史分页、草稿、Markdown 评审、同仓只读与冲突保护。F 的菜单应保留九个新增入口。CLI 历史不开放删除。
20. 若出现串页、错误审批、重复发送、停止无效或历史丢失，停止本次候选测试，保存必要的合成记录，关闭对应窗口和终端。运行 `npm run try:history` 在全新目录启动保留的 E 包。E 和 F 同为 0.2.0，请按文件名和 SHA-256 区分。不得用旧包还原用户配置或降级 CLI。只在所有窗口退出后清理本轮记录的 T。

Windows 的真实 .cmd、Linux、远程扩展宿主、真实账号与供应商 CLI、真实 Homebrew 以及 IDE 焦点、输入法和重载体验均未签收。请将异常与自测编号对应，隐去个人路径及凭据。验收止于 F。
