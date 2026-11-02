# 文档调度器

`document_scheduler.js` 管理一个文档会话的派生任务和视图交接。原生输入、选区和编辑事务仍同步执行，不排在分页任务后面。Rust 的后台解析线程保持独立，通过版本和视图代次校验返回结果。

源码、富文本和预览分别打包，因此通过同一 Window 上的 `Symbol.for('infinite-editor.document-scheduler.v1')` 共享实例。独立窗口拥有独立实例；独立编辑器测试可创建自己的 `DocumentScheduler`。

## 版本与所有权

| 字段 | 含义 |
| --- | --- |
| `documentRevision` | 新建、打开、替换文档的会话版本 |
| `editRevision` | 已提交到共同 Markdown 状态的编辑版本 |
| `contentEpoch` | 未提交的富文本输入也会推进的内容代次 |
| `viewEpoch` | 每次视图挂载推进的代次，切回同一模式也不复用 |

输入事务提交到 ProseMirror 之前推进 `contentEpoch`，使上一份内容的分页、预览和滚动任务立即失效。120ms 后的富文本提交只更新 `editRevision`，不重复取消同一份内容的分页。源码修改、共同撤销和重做则在共享事务提交时推进内容代次。

任务默认校验文档、内容和视图代次；预览额外校验已提交版本。内容提交和选区统计使用 `content:false`，读取执行时的最新状态，避免每次输入都把提交时间推后。新文档和视图销毁仍会取消这些任务。

## 任务与取消

同一视图按 lane 合并工作，不同 lane 不互相排队阻塞。开始运行的异步生产者仍需要遵守取消信号和分片预算。

```js
scope.schedule('preview', async job => {
  const result = await produce(job.signal);
  job.commit(() => publish(result));
}, { frame: true, edit: true });
```

- `job.promise` 在取消时立即完成，状态为 `cancelled`。
- `job.drained` 在生产者实际退出后完成。分页必须等旧任务的 `drained`，才能再次使用同一个离屏测量容器。
- `job.cleanup()` 注册的清理在完成、失败、取消时都执行。
- `job.current()` 和 `job.commit()` 阻止不响应取消的生产者发布过期结果。
- 失败只结束当前任务，不影响后续任务。诊断只保留最近 40 条事件，不保存正文。

| lane | 规则 |
| --- | --- |
| `content-commit` | 120ms 内合并，保留最早的提交定时器 |
| `selection-status` | 80ms 内合并，读取当前视图最新选区；富文本提交不再触发源码统计覆盖 |
| `pagination` | 输入后延迟 80ms，连续输入最多等待 250ms；取消旧版本并串行复用测量容器 |
| `page-paint` | 一帧内合并滚动和缩放绘制 |
| `preview` | 下一帧构建；等待脚本可取消，发布前校验文档、编辑和视图版本 |
| `mount-ready` | 事件驱动等待当前分页完成；失败或超时交给 Rust 回退 |
| `scroll-restore` | 当前视图持有的有界恢复任务，用户输入或内容变化立即取消 |

`maxWait` 的起点在新输入取消旧任务后仍保留，防止不断输入导致分页永远不能开始。它只限制排队等待，不能抢占一次浏览器原生布局。

## 模式交接

1. `beginModeSwitch()` 提交最新内容并生成带版本的票据，保留旧视图。
2. `commitModeSwitch()` 校验票据，取消旧视图派生工作，返回接受的快照；准备后又发生输入的票据被拒绝。
3. Rust 更新文档、编辑版本和模式信号；已经收到更新版本时不回滚正文。
4. 目标视图接管前，旧会话再提交最后的不可变编辑状态，覆盖 IPC 等待期间发生的输入。
5. 新视图获得新的 `viewEpoch`，旧作用域取消并释放；源码成功挂载、或富文本首次分页成功后完成切换。
6. 目标构造、解析或排版失败时，Rust 回到原模式，重新挂载已有正文；回退只执行一次。

切换未完成时拒绝并发切换。准备票据和挂载等待均有 30 秒上限。打开新文档会清理旧切换状态。

异步 Rust AST 投影在解析前记录 `viewEpoch`，同一文档重新挂载后也拒绝旧结果。富文本挂载另有递增 `mount_id`，防止较晚到达的挂载和卸载回调替换或销毁新实例。

## 排查入口

```js
window.InfiniteMarkdownEditor.schedulerStatus()
```

可查看当前四个版本、活动模式、切换阶段、任务 lane、完成/取消/失败计数及最近事件。分页的几何与读取次数仍由 `getPaginationMetrics(view)` 单独统计。

验证入口：`npm run test:editor`、构建 Web 后的 `npm run test:scheduler-browser`、`npm run test:scroll-progress-browser`、`npm run test:focus-browser` 和 `npm run test:pagination-performance`。故障注入测试覆盖富文本/源码构造失败后回退及重试，且检查正文保留和切换锁释放。

聚焦测试另注入“分页几何已提交、就绪状态尚未发布时取消”的场景，确认接替任务补齐就绪状态，不让挂载等待到超时；同一页面还在 Chromium 和 WebKitGTK 验证四种缩放下的原生点击。

调度器不会抢占同步 Markdown 序列化、浏览器布局或公式渲染，也不把 Rust WASM 解析自动移到 Worker。首轮大文档布局的长任务仍需独立优化，实测与范围见 [PERFORMANCE.md](./wysiwyg/PERFORMANCE.md)。
