# 编辑器修改记录接口

`store.js` 是文档会话的一部分，不依赖 AI、插件管理或聊天组件。源码事务统一驱动修改范围映射；所见即所得通过现有 Markdown/ProseMirror 位置映射绘制标记。`diff_view.js` 是正文面板与侧栏卡片共享的被动差异视图，预览不加载图片、不执行 HTML。

每组记录含稳定 `id`、来源 `owner`、文档/编辑版本、摘要、原文/新文及原始范围、当前映射位置与状态。支持 `pending / applied / undone / stale / discarded`。修改区域被后续编辑覆盖时保留历史对比，失效位置不再高亮，禁止单独回退；未受影响的修改范围随事务移动。Ctrl/Cmd+Z、重做和“撤销本次”使用同一文档历史。所有标记、比较视图和导航都是视图状态，不进入正文、复制内容或导出；打印隐藏标记。

核心通过 `documentChanges(window)` 取得共享实例，三个 bundle 使用同一个 Symbol 会话。文档切换会清空上一份文档记录。当前保留最多 32 组、约 800 万字符的前后快照，使用内存；这是审阅和版本管理的公共数据层，尚不表示磁盘版本库或持久审阅协议。

宿主接口 `window.InfiniteChanges`：

```js
const records = InfiniteChanges.list();
const record = InfiniteChanges.get(id);
InfiniteChanges.show(id, hunkIndex);  // 打开正文原生对比并标记位置
InfiniteChanges.hide();
InfiniteChanges.revert(id);          // 用户交互入口，精确回退仍可定位的这组修改
InfiniteChanges.record(snapshot, { owner, summary, edits });
// edits: [{from, to, before, insert}]，精确匹配当前文档，source offsets 为 UTF-16
```

`record()` 不执行修改。插件提出修改仍经 `document.propose` 的权限、范围、资源审阅和快照校验；宿主在应用时将同一 ID 转为已应用记录。普通来源也可使用核心记录接口，不需要安装 AI 包。核心 `onSnapshot/onApply` 由编辑器安装，插件 VM 不可访问。

插件 SDK 1.7 开放 `sdk.changes.get/list/show/hide`，只可查询/展示当前插件代次、授权范围内的自有修改，不能访问其他插件、设置批准策略或直接撤销/应用。`UITree` 新增 `{type:'changes', id:'change-...', value:changeSetId}`，在该节点由宿主绘制真实卡片。插件只能引用记录 ID，不能伪造宿主按钮。AI 在每条回复中存储本轮的记录 ID，因此新消息和新修改不会移动旧轮次的卡片。
