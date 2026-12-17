# JetBrains 发布后，VS Code 怎样持续跟版

[迁移主方案](README.md) · [首版消息清单](v0.7-events.md) · [只读审计脚本](audit.mjs)

目标是每个上游版本都有去向。日常让机器发现、比对、准备候选改动和跑测试，人负责行为差异、数据风险和发布。已实现本地只读比对、候选补丁回放校验、基线检查和预览打包工作流。已增加只读定时报告和手动补丁预演。工作流尚未推送或在远端执行。自动导入、草稿 PR 与发布保持关闭。

## H 只读跟版

[工作流](../../.github/workflows/upstream.yml) 配置为每六小时对账一次。定时只出报告。手动输入完整 SHA，可另选 prepare 导出待审补丁。只读获取公开仓库的裸镜像和正式 Release 清单，不安装上游依赖，不执行上游脚本。未签收时使用 [candidate.sha](candidate/source.json) 做演练，`verified` 保持 false。切换验收点前需同步更新干净导入和已审补丁，基准树不匹配时拒绝生成。

从 VS 仓库根目录复演本轮。以下命令用已有的 JetBrains Git 副本和公开发布元数据。GitHub CLI 只在下载元数据时使用，已有数组文件时可跳过该步。

```sh
jb="../jetbrains-cc-gui"
out="$(mktemp -d)"
node --test scripts/upstream/*.test.mjs
node scripts/upstream/contracts.mjs "$jb"
node scripts/upstream/candidate/check-patches.mjs
gh api --paginate 'repos/zhukunpenglinyutong/jetbrains-cc-gui/releases?per_page=100' |
  jq -s 'add | map({tag_name,draft,prerelease})' > "$out/releases.json"
node scripts/upstream/watch.mjs "$jb" "$out/releases.json" "$out/first"
node scripts/upstream/watch.mjs "$jb" "$out/releases.json" "$out/trial" "$out/first/tags.json" \
  768d91f6e379ffccdf7acd849314568cbff7574c --prepare
```

- `inventory.json` 列无稳定发布的标签、缺失标签、改指、分叉以及所有待处理目标。同 SHA 的多个标签合并。对照上次成功保存的 tags.json，异常时中止。定时任务缓存被清理时只能核对仓库中固定的标签。不要把首次无缓存当成完整历史核对。
- 报告目录按操作、基准、目标和 VS 提交命名。相同输入再次执行复用已有目录。新一轮元数据使用空输出目录。报告中 `changed` 是完整的 Git name-status 按 NUL 拆出的字段，`reviewHost` 独立标记生产 Java 的变动。
- `--prepare` 使用临时裸仓库和独立索引，把 VS 已审适配应用到目标树。只导出相对 VS 当前提交的共享目录差异。冲突时仅写报告和冲突清单，退出非零。未改动两端工作树、验收基准或远端。先审查依赖和路径，再在独立副本用 `git apply --check` 复核。没有共享目录差异仍需审查宿主。
- 对照 [H 记录](verify-release.md) 核对未测项。实际验收通过后才可写 lastVerified，核对已发布制品后才写 lastPublished。

## 1. 今天就能复核

从 VS Code 仓库根目录运行，要求本机有 Node 和 Git，且两个仓库已有对应 Git 对象。脚本仅用 Node 内置模块，不调用网络、不切换分支、不执行上游项目代码。它比较已提交内容，不含工作区内尚未提交的编辑。下面将结果写入新建的临时目录。

```sh
jb="../jetbrains-cc-gui"
out="$(mktemp -d)"
node --test scripts/upstream/audit.test.mjs
target=2a88d5f6e9331f6fe909f63edede17113db4cda3
localB=95e2d43897b91abd94c1e73b0eb568a1e47fda48
node scripts/upstream/audit.mjs "$jb" refs/tags/0.5.6 "$target" "$localB" > "$out/full-B.json"
node scripts/upstream/audit.mjs "$jb" refs/tags/v0.6.9 "$target" "$localB" > "$out/step-B.json"
node scripts/upstream/audit.mjs "$jb" refs/tags/0.5.6 "$target" 8fef3dabdb745bebd2e9f7c582faea89b8507cc7 > "$out/full.json"
node scripts/upstream/audit.mjs "$jb" refs/tags/v0.6.9 "$target" 8fef3dabdb745bebd2e9f7c582faea89b8507cc7 > "$out/step.json"
node -e 'const r=require(process.argv[1]); console.log(r.refs); for (const [dir,g] of Object.entries(r.paths)) console.log(dir,Object.fromEntries(Object.entries(g).map(([k,v])=>[k,v.length]))); console.log(r.events.introduced,r.events.retired,r.changedJava.length)' "$out/step.json"
printf '%s\n' "$out"
```

**G 的审计实测**　以 `9c147a15f8e4c7bd90c183a181c79b0d4eb6a286` 为 VS 参数对同一固定上游运行两次。0.5.6 起新增 73、移除 9、Java 路径 350，v0.6.9 起新增 13、移除 4、Java 路径 84。当前共有 202、JetBrains 独有 91、VS 独有 29。14 项协议通过预览路由分支与集合分发，静态数字不变。见 [G 消息表](v0.7-events.md#g-预览协议实测范围) 与 [补丁回放](candidate/README.md#g-补丁复核)。

**F 的审计实测**　固定上游未变，本地参数为 `6398e7c`。两个区间比对通过，0.5.6 起新增 73、移除 9，v0.6.9 起新增 13、移除 4。两个区间的当前声明均为共有 202、JetBrains 独有 91、VS 独有 29。静态解析能看到更新 Handler 的两项声明。其余八项在会话路由按渠道处理，仍会出现在静态差异中。实际归属与失败测试见 [F 消息表](v0.7-events.md#f-预览协议实测范围)。

**E 的审计实测**　将 VS 参数换成 `4c288eb`，两个区间均通过。0.5.6 至 v0.7 的上游消息新增 73、移除 9，Java 350 条路径。v0.6.9 至 v0.7 新增 13、移除 4，Java 84 条路径。与 E 静态声明交集 200，JetBrains 独有 93、VS 独有 29。工具按指定提交的 blob 读取 SettingsHandler 的共享偏好表，识别限定格式的键名拼接，拒绝未审查的表达式，不执行项目代码。动态直连和本地替代另见 [E 协议](v0.7-events.md#e-预览协议实测范围)。

后续将两个上游参数依次改为**上次已验收的完整 SHA**和**目标发布的完整 SHA**。VS 参数省略时使用当前 HEAD。来源必须能做祖先校验。浅克隆缺少对象时先在 CI 补全历史，分叉或重打标签时人工确认来源。不要把未完成的 0.5.6 移植写入正式验收记录。

| JSON 字段 | 用于决策 | 限制 |
| --- | --- | --- |
| `refs` | base、target、local 三个完整提交 ID | VS 与 JB 是不同仓库。base 仅指 JB 的对比起点 |
| `paths.webview`、`paths["ai-bridge"]` | `same` 两端一致。`upstreamOnly` 仅上游变。`localOnly` 仅本地不同。`diverged` 双方相对基准均不同且未对齐 | 取两个终点路径并集，含新增和删除。same 中也可能有已提前移植的更新。完整上游变更流水须另跑 Git diff |
| `events.jetbrainsOnly / vscodeOnly` | 事件到 Handler 相对文件名的映射。用来清点长期欠账 | 正则提取当前具体声明格式。无法证明已注册、可达、参数一致或回调存在 |
| `events.shared / introduced / retired` | 两端同名、上游相对基准新增与移除 | 新语法、动态拼接、页面直连、启动种子、响应和报错需另查 |
| `changedJava` | 上游两个提交之间 `src/main/java` 改动路径，禁用重命名检测 | 未包含测试、资源及 Gradle，不能替代全仓 diff |

本次固定起点为 `5a06d2502f7f09105d02a7cf702e2211a36c45cc`，目标为 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。首次盘点对 `diverged` 中三份都存在的文件额外做过文本合并实验。可在临时目录用 `git archive` 分别导出三个提交的这两个目录，对同一路径运行 `git merge-file -p "$vsFile" "$baseFile" "$jbFile" > /dev/null`。返回 0 代表文本可合并，1–127 代表有冲突，其他错误另查。脚本本身不合并文件。

## 2. 一次真实的版本增量演练

在同一个 VS 提交上，将上游比较区间缩小到 `v0.6.9 → v0.7`。这里演示如何分任务，VS 尚未达到 v0.6.9。全仓 135 次提交，Git 默认变更统计里 Webview 363 个文件，ai-bridge 56 个，生产 Java 84 个。脚本识别到上游新增 13 个声明、退役 4 个。

| 任务 | 新增或退役信号 | 负责范围与验收 |
| --- | --- | --- |
| Claude 插入和标题 | 新增 `steerCapabilitiesRequest`、`steer_message`、`sync_completion_title` | 进程与会话。插入绕过普通发送队列，保存确认状态与位置。旧 CLI 保持排队，过期标题不能覆盖新会话 |
| 跨页提问目录 | 新增 `load_turn_directory`、`load_history_turn` | 历史读端与 UI。索引未加载页，定位后回到最近一轮，期间新回复不丢 |
| 本地统计替换 | 新增 `usage_sync`、`usage_stop`、`usage_export`，移除 `tt_detect_cli`、`tt_ensure_server`、`tt_install_cli`、`tt_proxy` | 除 Webview 外移植 Java 的扫描、去重和缓存行为，带上 `src/main/resources/usage/` 的价格与声明。确认本地 CSV、图片、暂停续扫，再切入口 |
| CLI 更新 | 新增 `check_cli_update`、`install_cli_update` | 分渠道探测、提示、用户确认、忙碌延后、核验版本。先验证 Homebrew Codex，其他来源按能力提供说明 |
| IDE 表现 | 新增 `get_ide_background`、`set_ide_background`、`reset_pinch_zoom` | 豁免 IDEA 背景，缩放走 VS 方案。记录原因及隐藏条件 |
| 没改消息名的修复 | 另看 `git diff`、变更日志和上游新增测试 | 覆盖 Claude 重复流片段、回放中正文与思考、Codex 建议模式、DSH 历史、链接中的加号、大项目发送可取消。仅比消息名会漏掉这些修复 |

因此不能简单地“最新标签来了，就把两个目录同步并发版”。即使没有任何消息新增，Java 的历史、权限、数据处理和测试变化仍可能改变用户行为。

## 3. 第一次对齐后，谁维护哪些代码

| 范围 | 跟版规则 |
| --- | --- |
| JB `webview/` 和 `ai-bridge/` | 按锁定提交取原始快照，附来源哈希。保留上游测试、锁文件及许可。每次从干净快照重放允许的补丁，不用上次带改动的本地目录覆盖干净基线 |
| VS `src/`、`media/`、根清单、构建入口和 `.vscodeignore` | VS 独立维护。把首屏注入、通信、主题、拖放、品牌、VS 版本、贡献点、测试夹具放在 VS 管理范围。打包只取运行时文件 |
| JB `src/main/java/`、`src/test/`、`src/main/resources/`、`build.gradle` | 逐项分派“已覆盖 / 新增宿主实现 / 等价实现 / 平台豁免 / 待验证”。资源及基准数据按需导入并核对来源。对每个会影响用户的 Java 修复，移植一个输入和预期结果 |
| VS 必需的共享目录补丁 | 每项记录路径、理由、对应测试、退出条件。优先通过外部入口、配置和适配器消除补丁。能在双方共用的修复先回到上游，后续同步删除临时补丁 |

先以源快照接入，不要求现在就重组 JetBrains 工程。建议由脚本在临时目录取上游树，套用 `git apply --check` 验证过的少量补丁，生成候选与上次签收树的 diff。提交前核对旧树的未登记修改、大小写冲突、删除和重命名。C 已在 `25c7d52` 固定干净导入点。[候选清单](candidate/README.md)记录目录树、行为取舍和补丁退出条件。提交后执行 `node scripts/upstream/candidate/check-patches.mjs`，它仅操作临时导出。保留历史提交供 CI 获取，若要压缩历史须同步提供等价的原始对象来源。

不优先采用整个仓库 merge/cherry-pick，因一次上游提交常同时修改 Java、UI 和桥接。直接用子模块也无法自动补齐宿主行为。若两边能协调，连续两三次跟版后复盘重复工作，优先将消息类型、能力清单与脱敏测试样例做成双方使用的版本化产物，再考虑提取 UI 与 Node 包。若同一个业务规则持续在 Java 和 TS 重写，优先把与 IDE 无关的解析、去重和日志读取下沉到共用 Node 服务。

### 建议的同步记录

实际记录见 [source.json](candidate/source.json) 和 [patches.json](candidate/patches.json)，下面只是结构示例。本轮没有把 v0.7 标成已完成。

```json
{
  "repository": "zhukunpenglinyutong/jetbrains-cc-gui",
  "candidate": {
    "tag": "v0.7",
    "sha": "2a88d5f6e9331f6fe909f63edede17113db4cda3"
  },
  "lastVerified": null,
  "lastPublished": null,
  "waivers": [
    {"area": "ide-background", "reason": "IDEA only", "reviewOn": "host capability change"}
  ]
}
```

- 候选记录含原始标签、完整 SHA、发布日期和来源。验收完成后记录两个原始目录的 Git tree ID、适配补丁摘要、协议版本、测试报告和未支持项。已发布记录再关联 VS 版本、VS 提交和 VSIX 摘要。
- 仅创建 PR 不能提前推进验收点。仅通过测试也不能提前推进已发布点。新版本在途时，把来源放进队列，按 SHA 去重。允许合并几次小更新，但差异从上次验收点累计，每版修复都需有去向。
- 只移入紧急修复时单列来源提交和回归测试，不推进整版基线。重打标签、非祖先版本或目录树异常需人工核查，不能默认选择名称更大的标签。

## 4. 检测、候选 PR、发版

**触发方式。** 上游现有 `.github/workflows/build.yml` 在标签推送后构建、调用测试、再创建 Release。下游建议每 6 小时检查一次已发布且非预发布的 Release，并保留手动指定 SHA 的入口。另做每周标签对账，标出只有标签没有 Release 的情况。实际存在 `0.5.6`、`0.6.3`、`v0.6.6-fix1`、`v0.7` 等形式，也有变更记录写了 0.6.0 但本地无对应标签的情况。保留原名，按提交关系核对。参考 [GitHub Releases API](https://docs.github.com/en/rest/releases/releases)。

若两仓库都可配合，可在上游成功发布后向下游发 `repository_dispatch`，继续保留轮询补漏。接收端重新解析官方仓库的标签和提交，不把事件载荷直接当命令执行。跨仓权限只交给专用 GitHub App 或最小范围的令牌。参考 [GitHub Actions 触发事件](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)。

**每轮运行顺序**

1. 在只读任务获取上次验收 SHA 与目标 SHA，从指定仓库获取两者历史，防止缺少提交。运行本页脚本，并执行 `git diff --name-status -M` 和全仓变更摘要。把生产代码、测试、依赖、许可、资源和文档分别列出。特别检查上游 Java 与回调变化。
2. 按路径生成任务。Webview/桥接维护人处理纯共享部分，宿主维护人审核 Java 行为，发布负责人核对豁免和平台矩阵。一人维护时仍分三次检查。纯文档或已豁免变更只记账，沿用现有 VS 版本。
3. 再由独立任务从干净基线生成候选补丁和草稿 PR。冲突或未分类变更列出文件和负责人，禁止自动覆盖。测试任务不带发布凭据。脚本或依赖有变更时先审核安装与构建步骤。用同一个目标 SHA 更新同一份 PR，不重复建单。
4. 运行下面的检查。若失败，保持上次验收点，继续积累新差异。通过后再合并候选。发布记录写清“对齐的上游版本、适用功能、VS 专属变化、延期内容、升级/回退说明”。按 VS 自己的版本节奏发布，常规小更新可每周合并发一次，配置损坏、错误授权或核心 CLI 无法使用走独立修复。
5. 连续跟踪“已发布到发现、发现到候选、候选到验证”三个时长，以及未分类消息数、共享目录补丁数和最早待移植版本。建议 24 小时内产出影响报告，普通版本在一个工作日内分类。跨两版仍未处理的行为进入下一轮优先队列，禁止显示为已对齐。

## 5. 哪些验证通过才能发布

### 现有仓库能直接运行的检查

以下命令适合独立 CI 副本。根目录、webview 和 ai-bridge 三处都需要安装锁定依赖。根检查已包含宿主、上游与 VS 前端类型、各套测试及构建。CI 需要完整历史、Node 24.22.0、npm 11.19.1、Git、tar、unzip。

```sh
npm ci
npm --prefix ai-bridge ci
npm --prefix webview ci
node scripts/upstream/candidate/check-patches.mjs
npm run check:baseline
npm run package
```

G+ 参见 [设置中心记录](phases/07b-settings-center.md)。上述命令生成当前版本的 `vscode-cc-gui-<版本号>.vsix`。运行 `npm run try:center -- --install-only` 和 `npm run try:center -- --legacy --install-only`。只安装不会创建窗口或运行 DSH。保留 G 包作降级对照。跟版时核对 [设置消息](v0.7-events.md#设置中心-g-补充协议)、共享页面组件、`vscode-webview/` 和 `src/bridge/handlers/` 的保存归属。禁止把上游自动启动的 JCEF 写入链直接接回 VS。每次都重跑补丁回放、包内五个回执入口、两个模拟版本与同版本降级。人工步骤见 [G+ 验收](verify-settings-center.md)。

F 在独立导出执行 `npm run package:cli`，生成 `ccgui-phase-f-preview.vsix`。解包后执行 C–F 的宿主用例。当前与旧版分别执行 `npm run try:cli -- --install-only` 和 `npm run try:cli -- --legacy --install-only`。详见 [F 手测](verify-cli-providers.md)。需要重建 E 时使用第五阶段代码独立打包，保留已有原件。

E 的 `package:history` 调用 `npm run package`，独立输出 `ccgui-phase-e-preview.vsix`。用 `npm run try:history -- --install-only` 做无界面安装，另加 `--legacy` 复核旧能力环境。见 [E 成品验证与性能](phases/05-history-chat.md#执行记录) 和 [手测](verify-history-chat.md)。D 的 `ccgui-phase-d-preview.vsix` 必须保留，若需重建，在 `4ac60ee` 的独立导出执行 `npm run package:codex`。C 的回退包从 `1b46f08` 独立导出，不能用 D 的源码重建 C。打包先执行 `npm run check`。同一版本再次打包会自动加序号。也可用 `npm run package -- ccgui-review.vsix` 指定未占用的本地文件名。当前使用 VS 自有的版本生成和构建入口。**不能原样执行上游的 Gradle 版本读取及资源拷贝**。同时补测依赖的实际运行位置，区分 CI 的 Node、Extension Host 内置 Node、用户配置的外部 Node。

| 必过项 | 具体检查 |
| --- | --- |
| 协议 | 前端发送与宿主注册、回调与参数、进程控制与错误回执双向核对。枚举动态消息。对照上游 `handler/core/WebviewCallbackContractTest.java`，增加 VS 的未处理消息、重复投递和超时测试 |
| 会话 | 迁入上游 `docs/testing/chat-message-invariants.md` 和 `session-isolation.md` 的反例。用模拟数据跑相同文本不同附件、前后乱序、旧流晚结束、重放、同路径双窗口与权限失效 |
| 性能 | 依照 `docs/testing/chat-performance.md` 测 1,000/10,000 轮及连续 30 次尾更新。固定机器、相同样本对比旧 VS 与候选，记录首屏、滚动间隔、峰值内存和稳定历史被重建次数。先测本地基线再制定阈值 |
| CLI | 对照上游兼容工作流，Codex CLI 0.146.0 和 0.163.0，Claude Agent SDK 0.3.182 和 0.3.311，另抽测当前目标支持版本。使用临时 HOME 与离线夹具。未安装导致跳过不能计为兼容通过 |
| 平台 | macOS、Windows、Linux 的 VSIX 安装和冷启动。验证 Windows .cmd 及带空格、多行、非 ASCII 路径，远程 WSL/SSH/容器及多根工作区。最低 VS Code 1.85 和当前稳定版分别验证，类型包锁在 1.110.0，尤其检查 `RuntimeContextService.ts` 的终端事件，缺失时降级 |
| 打包 | 解压成品检查 dist、ESM 分块、字体、内联 Worker、`smol-toml@1.9.0`、`yaml@2.9.1` 和 `sql.js` WASM 均可加载，排除测试、夹具和调试资源。外部 Node 20 验证基本聊天和能力降级，Node 22.12+ 验证 SQLite，Zstd 单独探测 |
| 数据 | 用合成 HOME 和项目副本跑旧版升级、设置并发、失效写者、精确删除、脏文件撤销、持久化失败与整包回退。统计六源按上游 `docs/testing/usage-statistics.md` 对账，Hooks 按 `docs/testing/hooks-management.md` 逐项核对 |
| 产品行为 | 真实扩展宿主检查 15 个命令、两个侧栏和编辑器页。模拟浏览器测试不能证明 CSP、VS 资源路径、权限交互与成品安装正常。主流程不允许未知消息静默成功，平台豁免必须有隐藏入口及原因 |

### 首批可以直接拆出的三个改动

1. **基线与数据保护**。保留原 UI，修复 14 个类型错误，补批量删除、撤销、刷新和供应商写入负例，建立扩展、桥接、Webview 及 VSIX 构建任务。
2. **按页管理请求和会话**。从 `bridge.ts` 提取归属表与会话状态，先让旧 UI 通过双页并发、重载、迟到回调和审批回放。再把旧单参数回调换为可验证的多参数适配。
3. **v0.7 预览样板**。固定上游 SHA，只在独立预览构建使用新快照和 Claude 路径。打包安装，实际跑完“发送 → 询问 → 审批 → 插入/停止 → 重载 → 续聊”，通过后再扩展 Codex。
