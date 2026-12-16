# 03 · C 接入上游快照，验证 Claude 双页对话

讨论稿 · 未实施 · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**交付目标**。在独立预览 VSIX 中，用上游 v0.7 的界面和 Node 桥接服务完成 Claude 的发送、审批、停止、当前轮插入、重载与续聊。先证明 [B 的归属规则](02-sessions.md) 能支撑真实进程。其余渠道在预览中明确关闭，稳定分支保留 A 的原有渠道。

## 开工条件

- [ ] 确认可回到 A 的完整候选包。B 双页隔离测试已过，旧版关键行为有回放用例。预览使用工作区副本、独立用户目录和专用 CLI 配置。不要让两个版本同时写同一条真实会话。
- [ ] 目标固定为 `2a88d5f6e9331f6fe909f63edede17113db4cda3`。若上游已更新，登记后续候选，本轮继续使用已选提交。
- [ ] 运行 [sync.md 的首次盘点](../sync.md#1-今天就能复核)。VS 参数改成完成 B 后的提交，另保留上一轮历史基准结果。先分类本地变动，再导入上游。

## 建议提交

### C1 · `test: capture VS Code behavior before importing shared sources`

- [ ] 对 `localOnly`、`diverged` 的每组路径登记保留行为、移到何处、对应测试、由哪个阶段完成。至少覆盖主题/语言、选区、拖放、上下文、流式去重、队列、历史恢复、权限重放、启动与进程回收、A 的保护行为。
- [ ] 把需要长期保留的 VS 专属测试放到共享目录外。记录两个上游目录的原始 tree ID、来源 SHA、补丁清单与预览构建入口，不推进已验收点。
- [ ] 为 A 的回执逻辑准备新版协议映射。没有完成适配的写操作在预览中关闭，即使上游界面带有该按钮。

### C2 · `build: package pinned upstream sources with a VS Code entry point`

- [ ] 只在集成分支使用临时目录准备精确快照。取材命令如下，只写入新建的临时目录。检查差异和路径后再形成候选提交，不能向现有仓库直接解压。

```sh
jb="../jetbrains-cc-gui"
target=2a88d5f6e9331f6fe909f63edede17113db4cda3
stage="$(mktemp -d)"
git -C "$jb" rev-parse "${target}:webview" "${target}:ai-bridge"
git -C "$jb" archive "$target" webview ai-bridge > "$stage/source.tar" &&
  tar -xf "$stage/source.tar" -C "$stage"
```

- [ ] 保留两个目录的原名，按清单迁出 VS 专有入口。VS 构建从自己的 package.json 和 CHANGELOG 生成版本、语言与品牌信息。跳过上游读取 build.gradle 的 prebuild 及写 Java 资源的 postbuild。同步更新根构建命令和 CI，替代 A 中旧 Webview 的构建调用。
- [ ] 修改 `src/panel.ts` 的资源映射。保留 ESM 模块与动态分块，核对相对基址、CSS、字体、本地图片、内联 Worker 和 CSP。不要把 JCEF 域名作为资源来源。身份和草稿相关种子先于 React 初始化。
- [ ] 在 VSIX 中核验 smol-toml、yaml、sql.js 与 WASM 的运行路径。排除测试、夹具、脚本和多余平台资源。无服务时页面也应显示可理解的未就绪状态。

### C3 · `feat: own Claude runtime and control messages per session`

- [ ] 在 VS 宿主区分常驻调用、单次命令与控制消息，本阶段只启用 Claude 常驻通路。懒启动，空闲时按 token 响应 `idle_shutdown_request`。新请求到达时取消过期的退出请求。
- [ ] `src/bridge.ts` 负责调用适配接口。宿主根据工作区信任与实际 cwd 决定配置来源，按会话冻结运行参数，避免重复注入选区和终端内容。支持自定义 Claude 配置目录和 Ultracode 的能力判断，G 复用这套目录解析。
- [ ] 由宿主创建并校验 `executionScope` 与当前绑定、轮次的关系，沿用 B 的审批和回放机制。不能从关联字段推导授权。进程崩溃后清理待处理状态，禁止自动重发。

### C4 · `feat: restore Claude streaming and in-turn steering in the preview`

- [ ] 适配 `webview/src/main.tsx`、`hooks/useMessageSender.ts` 和 `hooks/windowCallbacks/` 的流式回调、快照修订和重载。验证后台续轮、思考块、工具结果、手动标题、compact 摘要与附件位置。
- [ ] 接通 `steerCapabilitiesRequest`、`steer_message` 与 `claude.getCapabilities`、`claude.steer`。只向当前前台轮次插入，区分已送达、下一轮、未确认。能力不足或拒绝时保留草稿和队列，不重复执行。

### C5 · `test: exercise Claude in the packaged two-panel preview`

预览快照依赖安装完毕后，在 VS 仓库根目录先跑以下离线检查。再运行 B 的路由与 A 的保护测试。最后安装真正的 VSIX。

```sh
node --test ai-bridge/daemon.cancellation.test.mjs ai-bridge/services/claude/steer-service.test.js ai-bridge/services/claude/steer-ledger.test.js ai-bridge/services/claude/project-trust.test.js
```

| 操作 | 预期结果 |
| --- | --- |
| 最低声明版本 1.85 和当前稳定版激活，打开双侧栏与编辑器页 | 无白屏或资源错误，缺失终端事件时可降级。类型包的版本不能代替实测 |
| 两页同时发送不同附件，P 页等待权限，Q 页停止 | P 继续等待且只接受自己的回答，Q 可继续新一轮 |
| 当前轮插入后重载，旧 CLI 再测一遍 | 新版显示真实送达状态和原位置，旧版安全保留队列 |
| 断开进程后重连，空闲退出时发起新任务 | 不串页、不自动重发，能明确识别连接失败并重新发起 |
| 尝试未适配的渠道或配置操作 | 页面给出明确状态，没有隐式执行或落盘 |

**通过与回退**。交给 D 的是可安装预览包、进程控制接口、来源记录及测试证据。页面与运行时版本不匹配、串流或权限丢失时，停止预览并回退到整套 B 或 A 构建。禁止混搭新旧目录。保留失败夹具供下次复测。

**执行记录**　起止 SHA ___ ｜ 两棵目录树 ID ___ ｜ C1–C5 提交 ___ ｜ VSIX 与平台结果 ___ ｜ 待处理项 ___
