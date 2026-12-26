# 第七阶段 G+ 设置中心人工验收

在 macOS 的 VS Code 中使用。请先关闭旧的测试窗口，保留个人窗口原样。所有操作都在临时用户目录和合成工作区里进行。界面、字体渲染、系统原生对话框、拖放、剪贴板、通知、导出图片及系统回收站效果由人工验收。

## 启动及识别环境

在 VS Code 仓库根目录，使用本机 Node 24.22.0、npm 11.19.1 和仓库已有的锁定依赖。以下第一条启动当前模拟版本，关闭测试窗口后第二条另启一套旧版本模拟环境。仅安装可追加 `--install-only`，VS Code CLI 路径不同可追加 `--code "/绝对路径/bin/code"`。

```sh
npm run try:center
npm run try:center -- --legacy
```

- 终端输出的 `CCGUI test profile` 路径下文称 T。脚本每次新建 T，将 HOME、USERPROFILE、CLAUDE_CONFIG_DIR、CODEX_HOME、其余各渠道目录、用户数据、扩展、临时目录和凭据存储隔离。只信任 T/P，检查 T/P 中存在 `ccgui-claude.json`、`cc-switch.db` 和 `review-skill.md`。只选择、读写 T 内的文件。若出现个人历史或登录提示，立即关闭这个测试窗口。
- 保持启动终端运行，DSH 模拟服务只监听回环地址。使用模拟 Claude SDK 和十个 CLI。无需登录、真实 Key 或外部服务。测试时不更换真实 Node、CLI、配置根目录，不安装 SDK、不执行市场命令、不打开社区链接。要模拟输入密钥只用 `demo-only`。
- 先做 A–C 的只读检查，再测试写入。需要初始供应商、Hooks 或精确统计样本时重新运行启动命令。不同 T 互相独立。在 T/P 打开侧栏作为甲，命令面板选择「CC GUI · 新建聊天页签」作为乙。

## A · 与截图逐项核对

1. 甲写一段不发送的草稿，点击聊天标题栏的设置齿轮。预期同一面板看到返回箭头、设置标题、分组侧栏和基础配置。外观、行为、环境三项横向切换，外观默认显示三种主题、语言、字号、UI 字体、代码字体、Diff 主题及颜色项。返回后草稿仍在，乙未进入设置。
2. 将甲宽度调到约 320 px，再放宽到 900 px。窄栏显示图标和悬浮提示，能滚到最下方，主区可滚动。宽栏显示标签。用 Tab 到导航项，再按 Enter 或空格切换。当前分类有选中状态。确认共有 11 个入口，简体中文下依次为基础配置、供应商管理、SDK 依赖、使用统计、Agents、Skills、MCP 服务器、Hooks 管理、权限配置、其他设置和官方交流群。文案随语言变化。
3. 从「其他设置」打开统计，待出现进度或数据后点返回，预期先到「其他设置」，再点返回才回聊天。扫描未结束时离开，不应继续向当前页追加统计。侧栏与编辑器页分别试一次。
4. 主题在跟随、亮色、暗色间切换，在「界面语言」手动切换到 English，再选 Follow VS Code，核对甲乙都恢复为 VS Code 的显示语言。选 90% 字号、Diff 主题及聊天颜色，返回查看聊天，再重开设置。预期有对应选中值、正文易读、色板可重置。跟随使用 VS Code 的主题和字体。取消自定义字体选择不会改原值。没有 IDEA 背景图开关。
5. 行为中切换发送快捷键、流式输出、历史启动加载、审批超时、通知和消息缩放，每次等待保存完成。重开页面核对。消息缩放使用与语言相同的下拉控件，只改变消息字号。通知和提示音使用滑动开关，分别开启后应出现对应的「仅在 VS Code 未聚焦时」选项。甲发 `approve ask` 仅甲出现审批。撤销一次通知设置后再次查询，核对实际值。
6. 环境中核对工作目录指向 T/P。尝试把 Node 路径填为 T/P/one.js 的绝对路径，预期拒绝，刷新和重开后原值不变。查看 Claude 目录或 CLI 路径时只测试取消。路径真改动需重新加载窗口并新建聊天。未信任工作区下不得成功改动受保护配置。

## B · 供应商、依赖与原 G 功能

7. 甲乙同时选 Claude，各发一次 `quick`。只在甲**输入区**的配置菜单中切换当前会话供应商为 Demo Claude。甲乙各发 `quick`，仅甲回复带 Demo。切回跟随全局。另测 Codex。重开设置不会隐式把某一页的选择写入全局。
8. 打开**标题栏齿轮**中的供应商管理，选 Claude Code。新增名称 GPlus、地址 `https://example.invalid/v1`、模型 `demo`。第一次取消原生密码框，确认列表无新增。再用假密钥保存。新增不激活，刷新仍在。编辑备注、拖动排序、重新加载检查。更换地址时应另询密钥，取消保留原记录。启用需原生确认。先切到另一项才能删除。Codex 标签重复。复杂 OAuth 或外部认证行不提供普通编辑入口。
9. 甲乙同时读同一引擎的列表，在甲更改一项，乙尝试用旧列表写入，预期提示冲突、需刷新，甲的结果不被覆盖。取消授权前仔细核对原生提示，撤销后不得静默切回本机账号。恢复时显式选回模拟供应商。
10. 「供应商管理 → CLI」核对 Codex 和九个 CLI 的探测状态、版本、折叠与显示选项。查看安装指南后取消，不执行命令。切到 Codex 对话后进入「SDK 依赖」，检查安装提示与 Claude Code SDK 卡片。当前模拟版本为 0.3.311，旧版模拟为 0.3.182，目标默认选中本机版本。只在隔离样本中临时改名 sdk.mjs 并用标题右侧按钮刷新，预期卡片保留、提示检查文件、无写入按钮。恢复文件并刷新后再次显示版本。离线时不显示最新稳定版，禁止安装、更换和移除。在迁移说明下方测试 CLI 手动检查及自动检查开关。
    - 联网验证使用另一个无凭据的临时用户目录和受信任的本地测试工作区。检查最新稳定版及「有更新」，选择较低版本应出现回退提示。核对原生确认框里的包名、目标版本及备份位置。下载时取消并刷新，当前 SDK 应保持原样。阻断 npm 访问后刷新，应提示内置版本并可重试，恢复网络后重试应重新显示稳定版。
11. 在「供应商管理 → Claude Code / Codex」进入导入备份区，分别选 T/P/ccgui-claude.json、T/P/cc-switch.db。先预览后取消，核对文件无变化。再完成明文与加密备份、错误密码、预览后改文件、重新预览后仅新增的测试。使用 [G2 第 7 步及后续](verify-settings-usage.md#g2--导入备份恢复) 的详细预期，旧的临时设置入口已替换。
12. 新开 T，在「Hooks 管理」查看两个同名合成项，分别核对作用域、单项禁用、重新启用、取消保存和只读受管规则。Codex 本地禁用后 T/P/.codex/hooks.json 不变。按 [G3 说明](verify-settings-usage.md#g3--hooks-声明和本地偏好) 核对备份和外部冲突。
13. 在新 T 打开「使用统计」，选覆盖今天的周期与全部来源。预期 Claude 155、Codex 60、DSH 24、OpenCode 15、Antigravity 30、Gemini 14，共 **298**。刷新无重复。切 Gemini 缺价为「—」，混合缺价标下限。按 [原 G4–G5 导出步骤](verify-settings-usage.md#g4g5--六源对账和分享) 在 T/P 验证 CSV、图片、复制、取消与同名保护。分享内容不应有原始提示词和密钥。

## C · 本地扩展、权限与提示词

14. 代理列表检查 G+ agent，新增、编辑、保存、刷新再删除新项。只用示例内容。
15. Skills 在「全部」中按范围分组，底部显示数量。必要时从「导入」菜单切到 Claude Code，筛选项目范围，找到 demo。收起时隐藏预览，展开后可打开并关闭演示。用右侧开关禁用、启用，对照 T/P/.claude/skills/demo/SKILL.md 及 .disabled 后缀。从「导入」选择项目范围，选 T/P/review-skill.md 导入，核对草稿后保存。删除只把所选声明送入系统回收站。Codex 项目技能测试本地启用状态。回收站失败时保留原文件。
16. MCP 在 Claude Code 和 Codex 标签间切换，检查搜索框、状态筛选、分组及底部计数。展开条目打开预览，关闭后开关不变。点「添加」选择手动配置，Claude 可选项目或全局，Codex 仅全局。只在离线 T 中测试本地声明，名称 demo，正文 `{"command":"offline-example","args":[]}`。先取消再确认。关闭、重新打开并核对开关，删除示例。无连接回执的启用项归入未知。内置模板从「添加」菜单打开，离线不访问在线市场。禁止运行模板命令。
17. 在 Claude 的「权限配置」里给 ask 加一行 `Read`，取消确认，核对 T/home/.claude/settings.json 不变。再确认，原 env.KEEP_ME 保留。在 VS Code 打开该文件并留下未保存改动，再提交另一组规则应拒绝。放弃手动试改，刷新重试。切到 Codex 后只看到原生沙箱选项，检查选定、期望、实际值。其他 CLI 不显示这两套写入控件。
18. 窄栏和宽栏均隐藏「提示词库」「增强提示词」「Commit AI」，使用统计和 Agents 之间没有空分组。「基础配置 → 行为」也不显示 AI 生成提交信息开关。现有配置及合成工作区的提示词文件保持原样。
19. 在「其他设置」切换输入历史补全，返回输入框观察变化。重新打开保持设置。「官方交流群」应显示本地微信公众号二维码、获取入群码的说明及扫码提示。悬停项目和反馈图标核对提示，页面不会自动访问外链。缩到 320 px 时二维码应完整显示且页面没有水平滚动。最后在甲运行 `hold`，乙打开和关闭设置、发 `quick`，只停止甲，乙回复不受影响。

## 重新打包及回退

日常使用 `npm run package`，在仓库根目录生成 `vscode-cc-gui-<版本号>.vsix`。重复打包自动加上递增序号，`npm run try:center` 使用当前版本序号最大的包。显式指定文件名时仍拒绝覆盖。以下命令从 HEAD 独立重建，不写入个人配置。

```sh
T="$(mktemp -d)" && T="$(cd "$T" && pwd -P)"
mkdir -p "$T/source" "$T/home/.claude" "$T/home/.codex" "$T/tmp"
git archive HEAD | tar -x -C "$T/source"
(
  cd "$T/source" || exit 1
  center_isolated() {
    env -i PATH="$PATH" LANG=en_US.UTF-8 HOME="$T/home" USERPROFILE="$T/home" \
      CLAUDE_CONFIG_DIR="$T/home/.claude" CODEX_HOME="$T/home/.codex" \
      TMPDIR="$T/tmp" TMP="$T/tmp" TEMP="$T/tmp" npm_config_cache="$T/npm" "$@"
  }
  for dir in . webview ai-bridge
  do
    center_isolated npm --prefix "$dir" ci --no-audit --no-fund || exit 1
  done
  center_isolated npm run package
)
printf '%s\n' "$T/source/"*.vsix
```

1. 退出测试窗口，待终端结束。运行 `npm run try:settings`，使用保留的 G 包和另一套全新 T。日常配置及正式扩展无需回退。回看代码可用 `git worktree add --detach "$(mktemp -d)/phase-g" 107cd8c`，不会重置当前分支。
2. 若需模拟原目录降级，关闭窗口，把下方 T 换成终端打印的**隔离测试目录**。只在其中运行。CLI 安装不会恢复此前修改的配置。要回到初始数据应另起干净测试环境。离线环境不会创建 SDK 备份，非离线更换旧版本时保留 `~/.codemoss/dependencies/claude-sdk.backup-<UUID>`，异常中断先停用扩展、检查目标和备份，保留两份后再恢复，禁止直接覆盖现有目录。

```sh
T="/替换为临时目录/ccgui-repair-xxxxxx"
test -f "$T/P/review-skill.md" && test -d "$T/extensions" && test -d "$T/data" && \
env -i PATH="$PATH" HOME="$T/home" USERPROFILE="$T/home" CODEX_HOME="$T/home/.codex" \
  CLAUDE_CONFIG_DIR="$T/home/.claude" TMPDIR="$T/tmp" \
  "/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code" \
  --user-data-dir "$T/data" --extensions-dir "$T/extensions" --use-inmemory-secretstorage \
  --install-extension "$PWD/ccgui-phase-g-preview.vsix" --force
```
