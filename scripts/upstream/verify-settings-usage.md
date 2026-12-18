# 第七阶段 G 隔离人工验收

[执行记录和限制](phases/07-settings-usage.md#执行记录) · [14 项协议](v0.7-events.md#g-预览协议实测范围) · [F 回归](verify-cli-providers.md) · [E 回归](verify-history-chat.md)

**以下界面交互全部待人工验收。** 开发验证使用合成数据、模拟 DOM、进程回环、解包和 VS Code CLI 无界面安装。请记录步骤编号、窗口和渠道，反馈时去掉个人路径、配置、正文和凭据。

## 运行一套全新的测试环境

在 macOS、Node 24、npm、Git 和 VS Code 已安装的环境下，从 VS 仓库根目录运行。使用现有包直接启动，每次生成新目录。第一条用于主要验收，第二条用于旧版回归，可分开执行。

```sh
npm run try:settings
npm run try:settings -- --legacy
```

只安装用 `npm run try:settings -- --install-only`，不启动窗口或 DSH。可追加 `--code "/其他绝对路径/bin/code"` 指定 VS Code CLI。扩展与 F 同为 0.2.0，不要在个人窗口覆盖安装。若要重建，在仓库根目录执行以下命令。打包拒绝覆盖已有文件。新生成的包留在临时导出内，换名构建可用 `npm run package:preview -- ccgui-g-review.vsix`。启动器读取标准文件名。

```sh
out="$(mktemp -d)"
git archive 9c147a1 | tar -x -C "$out"
cd "$out"
npm ci --no-audit --no-fund
npm --prefix webview ci --no-audit --no-fund
npm --prefix ai-bridge ci --no-audit --no-fund
npm run package:settings
```

1. 记下启动终端的 `CCGUI test profile` 路径，以下称 T。只信任合成工作区 T/P。确认 P 内有 ccgui-claude.json、cc-switch.db、review.md 和 one.png。T/Q 与 P 无关，T/P-worktree 是模拟的同仓工作树。只在 T 内选文件或保存。若出现个人历史、真实凭据提示或工作区不对，关闭该窗口。
2. 启动器隔离 HOME、USERPROFILE、CODEX_HOME、CLAUDE_CONFIG_DIR、其他渠道目录、临时文件、用户数据、扩展及凭据存储。保留启动终端，DSH 仅连接本机回环。Claude 与 Codex 分别使用假 SDK 和假 CLI，其他九个渠道沿用 F 的模拟器。不要登录、执行 Hook 命令、安装更新、粘贴真实凭据或用个人项目测试。可按需用下列命令记录校验值。在独立终端将 T 替换为本次打印的真实路径。

```sh
T='/在这里填入打印的完整临时目录'
test -f "$T/P/ccgui-claude.json" && shasum -a 256 "$T/home/.codemoss/config.json" "$T/home/.claude/settings.json" "$T/home/.codex/config.toml" "$T/P/.claude/settings.json" "$T/P/.codex/hooks.json"
```

## G1 · 当前会话和下一轮

3. 主侧栏为甲，命令面板「CC GUI · 新建聊天页签」为乙。都选 Claude，先各发一次 `quick`。在甲输入区打开配置图标，进入「切换当前供应商」，选 Demo Claude。两页再发 `quick`，仅甲离线回复带 Demo。乙的草稿、审批和会话短号不变。回到配置菜单确认选择，切回原 CLI 登录项。重复第 2 步校验，供应商选择不改变全局文件。
4. 甲在原登录项发 `hold`，输出中选择 Demo Claude。检查「下一轮生效」提示，当前轮仍可停止。乙应可正常发送。甲停止再发 `quick`，新回复带 Demo。两页切 Codex，用 Demo Codex 重复第 3、4 步。选其他 CLI 时不显示会话供应商切换。
5. 打开 P 中已归属的 phase-e-claude 历史，选 Demo Claude，重载 Webview 后再次打开同条历史，确认选择。新建聊天应沿用全局默认。模拟器不会把每次对话都写成可重开的真实历史。无原生 ID 的选择只随当前绑定保存。
6. 在另一套新 T 操作失效场景。选中 Demo Claude，备份该 T 的 home/.codemoss/config.json 到同一临时目录下的新文件。用编辑器只移除 claude.providers 中的 demo 记录并保存，再发 `quick`。应提示不可用并要求重选，不能悄悄用其他账号发送。关闭此窗口即可，余下步骤用第 3 步的主环境。

## G2 · 导入、备份、恢复

7. 点击聊天页顶部的铃铛「显示与通知」→「供应商管理」。后面的 Hooks 和使用统计也从此处进入。Claude Code 选择导入文件，先取消，再选 T/P/ccgui-claude.json。预期 demo-import 新增、Demo Claude 同名冲突、demo-copy 重复。重复项禁选，页面不显示密钥或配置原文。只预览不写入。重做第 2 步校验。
8. 预览后用编辑器在该样本末尾添加空白并保存，再勾选确认。应拒绝旧预览并要求重试。也可在选取操作发起 3 分钟后确认。重新选取，点「全选新增项」再确认，预期新增 1 个。再次导入已成功项为重复。选择冲突项只另存，原项保留。新建聊天默认不变，原生设置、CLI 登录授权和其他渠道保持原样。
9. 切 Codex，先用默认 cc-switch 入口，此环境没有默认数据库，应可恢复操作。再用指定文件入口选择 T/P/cc-switch.db。勾选 Imported Codex 并确认，重复导入应跳过。文件与 T/home/.codex/config.toml 不变。不要改用个人数据库。
10. 两个引擎分别导出到 T 内全新的 JSON 文件。空密码需要再次确认明文风险，先取消再接受。短密码、两次不一致应拒绝。可用专用测试密码 `演示-only-2026` 导出加密版。选择原文件名不能覆盖已有文件。文件选择、密码框均可取消，菜单能再操作。
11. 向同一引擎导入加密文件。错误密码不落盘，正确密码预览已存在的条目为重复，跨引擎文件被拒绝。另起一套新环境，只把主环境导出的合成备份复制到新 T/P，选择新增项恢复，原 Demo 仍保留，导入项可重新选择。明文、密码版都试一次。预览后切页或重载，旧确认不能写入新会话。

## G3 · Hooks 声明和本地偏好

12. 打开「Hooks 管理」。分别筛选 Claude、Codex 和项目级，搜索 offline。两边各有 PreToolUse / Bash 下的 offline-first、offline-second。源码与差异默认收起。来源中可见用户、共享项目和 Claude 本地覆盖文件，缺失项不能直接写入。只查看不执行命令。
13. Claude 共享设置先尝试停用第一项并取消。确认文件不变。再依次停用第一、第二项，通过共享提示和原生写入确认，依次恢复第二、第一项。看 T/P/.claude/settings.json，预期同一组命令原序、matcher 和 other 均保留。T/P 中不新增备份文件。停用记录与编辑备份位于该扩展私有 globalStorage 的 hooks-v1。
14. 查看 Claude 的项目源文件，切到源码。只改一条合成命令的后缀，展开审查修改，保存并确认。原生提示显示目标文件。留在同一编辑会话，在更多操作中恢复上次备份。预期声明恢复，外部字段不变。再试非法 JSON、写入非 Hooks 字段或取消，草稿可继续调整且文件不变。
15. 打开编辑器后，另在 VS Code 文本编辑器修改同一临时文件但不保存。返回 Hooks 保存应拒绝。将外部修改保存，再用旧版本提交应提示冲突。重读后才可继续。也可让原生确认等待超过 24 秒后再点写入，确认不会迟到落盘。
16. Codex 项目 Hook 开关只更新 T/home/.codex/config.toml 的用户偏好。比较 T/P/.codex/hooks.json 前后校验值，确认原声明不变，用户文件的注释和 keep_me 保留，未添加工作区信任。重新启用后查询状态。将单独一套 T/P/.claude/settings.json 改为只读后刷新，写入应受阻。工作区不受信任时不得写入。

## G4、G5 · 六源对账和分享

17. 在**未修改统计样本**的 T 中进入「使用统计」，选择包含生成时间的日期范围和全部来源。打开同步详情，等首次扫描完成。下表只比较 token，E/F 的合成历史还可能贡献对话轮次。退出重进、再次同步应保持 298。跨午夜时扩大日期范围。

| 来源 | 样本（相对 T/home） | token 与预期 |
| --- | --- | --- |
| Claude Code | .claude/projects/usage-g/sample.jsonl | 155。首条出现两次，去重后输入 100 + 30，输出 20 + 5 |
| Codex | .codex/sessions 与 archived_sessions 的 rollout-g.jsonl | 60。累计输入 50 含缓存 10，输出 10，归档不重复 |
| Antigravity | .gemini/antigravity/brain/g/.system_generated/logs/transcript.jsonl | 30。输入 10，输出 20，与 Gemini 分列 |
| DSH | .dsh/sessions/p/g/session.v2.jsonl | 24。输入 10、输出 5、缓存 2 + 3、推理 4 |
| Gemini CLI | .gemini/tmp/g/chats/session-g.json | 14。快照 8、10、0、4，重置后继续计数 |
| OpenCode | .local/share/opencode/storage/message/g/msg_g.json | 15。输入 1、输出 2、缓存 4 + 5、推理 3 |

18. 侧栏调至约 320 px，检查同步详情、滚动、主题、日期、来源选择和分享按钮可达，切换周期或来源只重算报表。单选 Gemini 等全缺价数据应显示「—」，混有缺价时费用显示「≥」，不丢 token。统计不发起供应商请求。
19. 复制 Claude 的 sample.jsonl 为同目录 copy.jsonl，再刷新仍为 298。复制第二条不同 ID 的记录到文件末尾，把新行的消息 ID 改成 g3，保持输入 30、输出 5 和时间不变。同步后合计 333，再次同步仍为 333。把两个样本移到 T 根目录后再刷新，已记用量保留。后续对账请重新生成环境。
20. 在新 T 的 home/.dsh/sessions/p/g 目录里另建 session.v3.jsonl，写入一行无效 JSON 并换行。刷新应标明 DSH 部分失败，其余来源可看，旧有效版本仍可用。将无效文件移出扫描目录，点 DSH 重试，恢复 298。若源库有活动 WAL，先让写入方正常关闭再重试，勿删除数据库边文件。
21. 若样本过小来不及暂停，可在**新环境首次打开统计前**运行下段脚本。T 使用第 2 步的变量。脚本校验目录、只在合成样本旁独占新建文件，约需 90 MB。打开统计后立即暂停，继续，再隐藏或关闭页面。重开后等扫描完成，预期 200,298。重复同步不翻倍。另一页并发打开时允许提示忙，前页退出后可重试。

```sh
node - "$T" <<'JS'
const fs = require('node:fs'), path = require('node:path')
const root = fs.realpathSync(process.argv[2])
const dir = path.join(root, 'home/.claude/projects/usage-g')
if (!path.basename(root).startsWith('ccgui-repair-') || fs.realpathSync(dir) !== dir ||
    !fs.existsSync(path.join(root, 'P/ccgui-claude.json'))) throw Error('请核对 T')
const file = fs.openSync(path.join(dir, 'pause.jsonl'), 'wx', 0o600)
const timestamp = new Date().toISOString()
try {
  for (let i = 0; i < 200; i++) {
    const rows = Array.from({length: 1000}, (_, j) => JSON.stringify({timestamp, type: 'assistant',
      message: {id: 'pause-' + (i * 1000 + j), content: 'x'.repeat(300), model: 'claude-sonnet-4-6',
        usage: {input_tokens: 1, output_tokens: 0}}}))
    fs.writeFileSync(file, rows.join('\n') + '\n')
  }
} finally { fs.closeSync(file) }
JS
```

22. 恢复到标准样本，在分享面板里导出 CSV，先取消，再用全新文件名保存。预期每行只有日期、来源、token 分项、费用与对话次数，合计 298。抽查没有模型名、项目路径、账号、正文或凭据。保存到已有文件应失败并保留原文件。
23. 保存 PNG，先取消再保存。查看分辨率、排版、深浅主题与 Visual Studio Code 标识。试复制图片并粘贴到本机可接收图片的临时文档。被剪贴板权限拒绝应显示失败，可继续保存。关闭选择器或统计页后不得出现旧成功提示。确认没有上传或自动打开网页。

## 回归与回退

24. 回到聊天页，甲 Claude 发 `approve ask`，乙 Codex 发 `hold`，只停乙。按 [F 的逐渠道步骤](verify-cli-providers.md#逐渠道专项) 检查其他 CLI、旧版能力和 [E 的历史与评审](verify-history-chat.md)。预期审批、草稿、队列和停止各归原页，旧统计不叠加。
25. 单项停止时，供应商在本会话切回原项并等回执，未确认导入直接退出，Hooks 仅在当前版本仍匹配时使用编辑备份或反向开关，统计暂停并关闭。已导入条目不会随退出删除。冲突时保留外部版本，核对差异，禁止整文件覆盖。完整回退先关闭 G 窗口、等待启动终端退出，再在原仓库执行 `npm run try:cli` 启动独立 F 环境。仅在窗口全退出后按实际记录清理自己的临时 T。勿把临时配置复制回个人目录。

Windows、Linux、远程扩展宿主、真实账号、真实供应商网络、真实编辑器焦点与剪贴板权限均未签收。验收止于 G。
