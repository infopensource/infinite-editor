# 编辑器性能与验收

## 执行边界

- ProseMirror 和 CodeMirror 管理编辑事务、选区及共享撤销历史。Rust 管理带版本的文档快照、布局、资源、存储和导出。分页不改写文档模型，不从分页 DOM 反推 Markdown。
- 原生解析任务使用两个后台线程和两个排队位置；队列满时异步等待。取消等待或排队任务会释放其快照，正在运行的工作仍需完成。调用方持有的有效等待任务不受队列容量约束。
- 字数、大纲与源码预览共享 `Arc<str>` 正文；隐藏预览不订阅正文更新。字体 CSS 按布局和资源缓存，大纲的 UTF-16 偏移转换线性扫描正文。
- WASM 后台入口目前仍是同步回退，不会自动进入 Web Worker。
- 内容、文档和视图版本决定异步结果能否发布。取消分页后，必须等待旧生产者退出才能复用测量工作区，详见[文档调度器](../DOCUMENT_SCHEDULER.md)。

## 缓存与内存

全文 Markdown 和外部源码映射各只缓存最近一次快照。以旧文档节点为键缓存全文会随撤销历史保留每个版本的完整字符串；当前仅对不可变顶层块保留弱引用缓存，撤销时可以复用未变块。

Node v20.20.2 的同一工作负载包含 200 个段落、648,518 个字符，并保留 121 个不可变文档根；GC 后新增 JS 堆从 152.46 MiB 降至 1.82 MiB。复现命令：

```sh
node --expose-gc --max-old-space-size=512 scripts/profile-projection.mjs
```

这个数字不包含浏览器 DOM、排版、Rust 或 IPC，也不是应用总内存或峰值上限。公式任务会合并并在销毁时取消；编辑与测量 DOM 仍随正文规模增长。

## 回归门槛

`npm run test:pagination-performance` 使用 `examples/long-paragraph-test/document.md` 的完整正文及图片，覆盖短段落输入、最长段落输入、任务取消、源码修改和模式往返。

- 空闲、选区变化以及重开后的空闲不增加测量读取。
- 首次 Range 读取少于 30,000 次；过期任务确实取消，源码往返一致。
- 增量序列化和索引数量不超过输入事务数量。
- 单次输入事务低于 50 ms，输入间定时器额外延迟低于 100 ms。
- 同步构造时间、首轮布局长任务、原生按键到绘制机会分别统计，不能互相替代。

本机参考：244,229 字节、297 页的专项用例中，60 次输入最慢事务 25.9 ms，空闲和选区的额外读取均为 0；构造阶段仍出现 496 ms 长任务。门槛是本地回归上限，不保证其他设备上的帧率。

## 原生按键与桌面通信

原生按键诊断每 80 ms 输入一次 `x`，每个场景 24 次，覆盖文首、文尾、分页和无缝视图。WebKitGTK 2.52.6 的分页视图文首参考值如下：

| 源码 UTF-8 字节 | 顶层块数 | 按键到绘制机会 P50 / P95，ms |
| --- | ---: | ---: |
| 97,378 | 320 | 9 / 10 |
| 388,559 | 1,274 | 12 / 13 |
| 1,553,639 | 5,093 | 21 / 22 |

这是 `keydown.timeStamp` 到动画帧后的任务所估计的绘制机会，不是硬件到屏幕的完整延迟。合成正文不含图片、公式、嵌入字体或巨型单段落；诊断没有 Dioxus textarea 接收方和 Rust 工作区，因此不含完整桌面 IPC、事件解码和状态更新成本。WebKit 的空 Long Tasks 结果也不能证明没有阻塞。

当前依赖 Dioxus 0.7.3 的原生输入事件编码使用 `String.fromCharCode.apply(null, contents_bytes)`。WebKitGTK 2.52.6 的合成测试中，98,455、196,759、393,367 字节成功，1,573,015 字节触发 `RangeError`，发生在发送前。普通桥接仍传全文：块缓存不等于增量通信，不能用浏览器分页测试通过宣称此限制已解决。

```sh
node scripts/profile-input-browser.mjs
# Linux 系统 Python，需 GI、GTK3、WebKit2 4.1 和 broadwayd：
/usr/bin/python3 scripts/profile-input-webkit.py
# native.js 路径取自当前 Cargo 缓存中的 Dioxus 依赖：
/usr/bin/python3 scripts/profile-input-webkit.py --bridge-encoding /absolute/path/to/native.js
```

报告写入 `/tmp/infinite-*-input-*/report.json`。WebKit Broadway 显示号和端口可通过 `--display`、`--port` 调整。完整桌面验收需要记录按键、事务、投影、IPC、Rust 更新和绘制机会各阶段。

## 未解决的边界

- 源码投影仍遍历顶层块、拼接全文，并通过同步事件传输。巨型段落、顶层列表和表格仍按整个受影响块处理。
- 编辑 DOM 和第二个测量 EditorView 尚未整体虚拟化。单次浏览器布局、DOM reconciliation、公式渲染及事务不能被协作预算抢占。
- 分页输入延迟和最大排队时间只约束等待，不保证一次原生布局完成时间。
- 单行表格高于整页、复杂跨页单元格、百万字符文档、桌面 WebKit、真实中文输入法和导出需要分别验证。
- 后续若改增量同步，必须保留版本连续性、缺口恢复、大快照分片、组合输入保护、跨视图历史，以及保存/导出/关闭前的一致快照。单纯延长同步定时器可能让保存读到旧正文。

## 验证命令

构建和测试限制并发；浏览器性能测试单独运行，避免与编译争抢 CPU。

```sh
CARGO_BUILD_JOBS=1 cargo test --offline --no-default-features
NODE_OPTIONS=--max-old-space-size=768 node --test --test-concurrency=1 web/*.test.js
CARGO_BUILD_JOBS=1 npm run test:pagination-browser
npm run test:focus-browser
npm run test:scroll-progress-browser
npm run test:notes-browser
npm run test:pagination-performance
```

真实 Chromium/WebKit 点击、滚动和输入回归与单元测试互补。手工输入法验收不能由 jsdom 的组合事件模拟替代。
