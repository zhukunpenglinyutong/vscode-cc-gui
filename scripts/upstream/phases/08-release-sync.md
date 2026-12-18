# 08 · H 验收发布候选，演练下一次跟版

0.2.1 候选 · [实测与待验](../verify-release.md) · [阶段索引](../README.md#执行文档) · [跟版细则](../sync.md)

**交付目标**。给出能安装、升级和回退的 VSIX，能说明相对 JetBrains v0.7 已支持的体验、平台差异与延期项。再做一次不会改动稳定分支的跟版演练。生成候选、正式发布和启用跨仓自动化是三个不同动作。

## 开工条件

- [x] 汇总 A–G 的已验证提交、测试报告、候选包和未决项。锁定本次 VS 提交、上游完整 SHA、目录来源、适配补丁和依赖锁文件。记录能正常工作的旧包校验值。
- [ ] 准备 macOS、Windows、Linux 独立用户目录与临时项目。另准备 WSL、SSH 和容器。用合成数据验证升级和失败场景，账户联调单独记录，不把凭据写入仓库或制品。
- [x] CLI 的支持依据逐项写在报告里，区分单元模拟、原生 CLI 夹具、真实 IDE 和账号联调。缺运行环境填写“未测”，不能用别的平台结果代替。

## 建议提交

### H1 · `test: verify supported host messages and platform exceptions`

- [x] 对照 [首轮差异清单](../v0.7-events.md) 回填证据。原有 107 个独有声明按 B 4、C 5、D 24、E 27、F 10、G 14、跳过 3、选做 20 对账。VS 独有的 27 个要有保留、别名或退役去向。
- [x] 重查 186 个同名声明，优先覆盖发送、切换、审批、取消、撤销、删除、配置与导出。把未经过 Handler 的页面事件、启动变量和运行时控制消息列在独立小节。对同名但载荷不兼容的调用加入契约用例。
- [ ] 每个可见功能都要有调用、接收、结果和异常处理。无法提供的平台能力隐藏入口并注明原因。一般延期项须明示，高风险功能不得靠豁免跳过故障。

### H2 · `ci: validate packaged extensions and upgrade paths across platforms`

- [x] 从空依赖目录安装并运行 C 后的 VS 专用构建与完整回归。解压 VSIX 检查入口、动态分块、字体、Worker、Node 依赖、WASM、价格表和第三方声明。移开源码目录后安装并冷启动。
- [ ] 在最低声明版与稳定版核对 `package.json` 的 15 个命令（原 13 个加两条 Markdown 命令），主次侧栏、编辑器页、选区、拖放、SCM、Quick Fix、模板、向导、主题、语言和日志。重点验证无终端集成的环境。
- [ ] 使用同一份合成数据走 0.2.0 → A 修复候选 → 新候选 → A 修复候选。比较会话、草稿、配置、历史、供应商与工作区文件。候选独立索引可重建，原始日志绝不可回滚覆盖。

| 环境 | 重点检查 | 失败时的处理 |
| --- | --- | --- |
| 三个桌面系统 | 首次安装、升级、双页并发、断线和恢复、旧八渠道 | 记录复现版本，阻止受影响的候选发布 |
| Windows | 带空格和中文路径、.cmd 启动器、多行输入、进程退出 | 保留退出码与脱敏日志，核对遗留进程 |
| WSL、SSH、容器 | CLI、HOME、文件、链接打开分别落在正确一端 | 暂停不可靠的写操作，明确支持边界 |
| Node 20 和具备 SQLite 的新版外部 Node | 基本聊天、部分历史降级、Zstd 单独探测 | 缺某项能力只关闭相关读端，不能报告空历史 |

### H3 · `ci: report upstream releases and prepare isolated sync candidates`

- [x] 按 [跟版流程](../sync.md) 建议设置定时与手动入口。第一步只生成报告，检测重复 SHA、非祖先、同名标签改指、连续两版在途。对账普通标签和已发布 Release。
- [x] 用下列两个固定区间验证当前清点工具。最后一个参数故意使用迁移前 VS 提交，复现实验不能依赖正在开发的 HEAD。须保留两端需要的 Git 历史。脚本仅分析静态声明和路径，完整行为另查测试与全仓 diff。

```sh
jb="../jetbrains-cc-gui"
old=8fef3dabdb745bebd2e9f7c582faea89b8507cc7
out="$(mktemp -d)"
node --test scripts/upstream/audit.test.mjs
node scripts/upstream/audit.mjs "$jb" refs/tags/0.5.6 refs/tags/v0.7 "$old" > "$out/full.json"
node scripts/upstream/audit.mjs "$jb" refs/tags/v0.6.9 refs/tags/v0.7 "$old" > "$out/step.json"
node -e 'const {events:e,changedJava:j}=require(process.argv[1]); console.log(e.introduced.length,e.retired.length,j.length)' "$out/step.json"
```

- [x] 单步预期为 `13 4 84`。确认能发现统计服务替换、跨页目录、Claude 插入及更新提醒。再加入一个只修改 Java 行为、没有新增消息的样例，报告仍应提示宿主复查。
- [ ] 正常跟版使用最后验收的上游 SHA、目标 SHA 及当前 VS 提交。在临时目录生成候选，补丁冲突时输出清单，两次输入相同 SHA 不重复创建候选。自动创建草稿 PR 的权限另行配置，试跑时不要推送或发布。

### H4 · `docs: record verified coverage and release rollback instructions`

- [x] 更新中英文说明、变更记录、已知限制和回退方法。同步扩展版本与锁文件，保留 VS 独立编号。记录 VSIX 文件名、SHA-256、测试环境、未测项及上一可用制品。
- [x] 在验收通过后才推进 `lastVerified`。正式发布成功且核对制品后才推进 `lastPublished`。单独移入的紧急修复记录来源，不能推进整版基线。
- [x] 最终给出“可发布 / 仅供预览 / 暂停”判断和理由。未明确决定发布时只交付候选，不创建远端标签、不提交市场。

## 回退与执行记录

出现串页、错误授权、重复发送、覆盖用户更改、配置丢失或历史不可读，停止分发，按归属释放任务并切回已验收的整包。核对持久文件的外部变化，再决定是否需要恢复。保留失败版本、复现步骤和不含用户数据的夹具。

| 记录 | 2026-12-17 |
| --- | --- |
| H1–H4 | 基于 `a72c1a6` 与本地 H 改动。候选、回退包和锁文件摘要见[验收记录](../verify-release.md) |
| H1 | [协议清单](../contracts.md) 覆盖原 320 条声明，停用消息经实际宿主拒收。未逐个验证全部可见交互 |
| H2 | macOS 和隔离 Linux 容器实测 1.85.0 及 1.151.0。稳定版通过旧包 → A → H → A。Linux 补验模板、重命名、剪贴板、Markdown、双根隔离与重载问答。1.85 上旧包无法激活。Windows 和远程环境未测 |
| H3 | 两次历史报告哈希匹配。候选生成、重复触发、分叉、标签移动、仅 Java 变化和补丁冲突已演练。当前从固定快照试跑，首次验收后的增量尚待实际触发 |
| H4 | 仅供预览。未打远程标签，未发布。`lastVerified`、`lastPublished` 均为 null |
