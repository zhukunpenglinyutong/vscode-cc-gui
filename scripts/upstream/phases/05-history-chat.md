# 05 · E 长对话、历史恢复与聊天交互

讨论稿 · 未实施 · [阶段索引](../README.md#执行文档) · [消息清单](../v0.7-events.md)

**交付目标**　在 Claude 或 Codex 回复期间跳到尚未加载的旧提问，查看当时的附件、工具和回复，再回到最新消息。整个过程不丢字、不重复发送、不改变另一个页面的会话。预计 8–14 人日。

## 开工条件与分工

- [ ] B 已提供按页路由、切换令牌和展示回执。C 的 Claude 和 D 的 Codex 已可续聊。拿到 [D 阶段](04-codex.md) 的线程列表、读取、空页和失败样例。
- [ ] E 负责两渠道共用的历史加载、显示和交互。Codex 原生数据由 D 提供，其他渠道在 F 接入同一套接口。删除和撤销沿用 A 的保护。
- [ ] 录制改动前的同机性能基线。准备同文不同图、跨页工具、延迟快照、两个工作区和中文输入法用例。按消息清单 E 核对 27 项，另记不经过 Handler 声明的评审回执。

## 建议提交顺序

- [ ] **E1** `feat(history): page turns without replacing live messages`
  从 `src/bridge/handlers/HistoryHandler.ts` 和 `src/bridge/services/HistoryService.ts` 接入按轮分页，区分会话列表游标和会话内游标。首屏只显示最近一段，前插旧页保持视口。验证请求归属与分片完整性，等待本页确认呈现后标记完成。丢片保留可重试游标。
- [ ] **E2** `feat(history): restore sessions with cancellation and retry`
  支持自动加载、手动加载、取消和超时，默认 30 秒，范围 5–120 秒。切会话、重新绑定或恢复被新消息抢先时，废弃旧请求。无权限、日志暂不可读和记录已删除各有不同提示。验证错误提示不会清空正在回复的内容。
- [ ] **E3** `feat(history): navigate questions across pages`
  对接上游 `webview/src/hooks/useHistoryDirectory.ts` 和 `useHistoryLoader.ts`。完成日期分组、收藏、按标题或 ID 搜索、目录定位和返回最新。标题重生成不能覆盖并发手动改名。Git 远端匹配默认关闭，启用后只扩展查找范围，移除 URL 凭据，仍按原工作区限制写操作。
- [ ] **E4** `feat(chat): preserve queued drafts and grouped tool results`
  核对上游 `useMessageQueue.ts`、`useAppChatController.ts` 与回调。编辑、拖动和立即发送均保留原消息身份与附件。立即发送等待当前轮确认结束，拒收时保留手动重试。工具按调用 ID 归组，同文件多次编辑合并展示，展开或折叠不改变底层撤销范围。
- [ ] **E5** `feat(chat): adapt attachments zoom and notifications to VS Code`
  协调 `ClipboardHandler.ts`、`FileHandler.ts`、`SettingsHandler.ts` 和 `src/panel.ts`。异步粘贴绑定目标草稿，预览本地图片前检查路径范围。外链交给系统浏览器。只缩放消息区，保留字号设置、RTL 和代码方向。按焦点与声音偏好通知，点击返回所属页。
- [ ] **E6** `feat(review): hand off Markdown comments to a selected chat`
  用 VS Code 选区、评论线程或装饰器关联原文、范围与文档版本。选目标会话后，通过 `artifact_review_ready` 和 `artifact_review_ack` 或等价回执只插入一份草稿，由用户决定发送。原文变到无法定位时提示重选。验证 Markdown 和 JSON 保存、失败与取消。
- [ ] **E7** `test(chat): cover history races and long conversations`
  固化下表中的乱序、滚动和窄屏场景。按上游 `docs/testing/chat-performance.md` 对比 1,000 和 10,000 轮、连续 30 次尾更新。记录恢复耗时、更新 P95、滚动间隔及峰值内存。发现相同样本可复现的退化时先定位再合入。

## 验收与回退

在 C 的 VS 构建生成版本信息和前端产物后，从预览源码根目录运行。压测要求 Playwright Chromium 已安装，若构建目录变化需替换 `dist`。

```sh
cd webview
./node_modules/.bin/vitest run src/hooks/useHistoryDirectory.test.ts src/hooks/useMessageQueue.test.ts src/hooks/windowCallbacks/ src/useAppChatController.test.tsx
node scripts/benchmark-chat.mjs dist --stress
```

参考上游 `webview/e2e/turn-directory.spec.ts`、`message-queue-edit.spec.ts` 和 `chat-zoom.spec.ts`。真实预览包还要逐项验证。

| 操作 | 通过条件 |
| --- | --- |
| 连发两次“继续”，各带不同图片，发第二次前延迟旧历史回包 | 两个回合和附件各自保留。前插旧页后返回最新，正文与思考完整 |
| 取消恢复后切页并发送，再放行旧结果 | 当前页内容、标题和草稿不变，原页仍可重试 |
| 两个 worktree 共用远端，先关再开同仓历史匹配 | 默认列表隔离。开启后能发现同仓历史，不能跨目录撤销，日志中无凭据 |
| 拖动带图的排队消息，点击立即发送，模拟桥接拒收后手动重试 | 保留完整附件和消息顺序。刷新模型目录不会自动重发，手动重试只执行一次 |
| 320 px 侧栏和宽编辑器分别做输入法选词、粘贴、缩放、RTL、暗亮切换 | 无误发送、附件串页或控件遮挡，代码保持从左向右 |
| 评审中修改原文，重复送达回执，再取消导出 | 不错挂、不重复插入、不自动发送，取消后可重新导出 |

按提交分别关闭出错的目录、自动恢复、批注或预览入口。若出现历史覆盖、串页或重复发送，停用候选包，回到 D 的完整预览包。保留原始 CLI 日志与草稿，只重建可再生的索引。

## 执行记录

- 起止提交、预览包、设备与样本　____
- 交互验收、性能对比、失败项复测　____
- 交给 F 的历史接口与样例、回退验证　____
