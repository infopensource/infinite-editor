# 表格编辑

表格操作已经接入正式 Dioxus 编辑器的所见即所得视图，使用 ProseMirror 文档、编辑事务、统一撤销和现有文档保存。`previews/table-editing` 仅保留早期交互原型。

## 操作

- 功能区的「表格」选项卡集中提供插入、行列操作、合并拆分、平均列宽、对齐、边框和底色。所见即所得视图中的选区决定哪些编辑命令可用。
- 点击单元格编辑；离开当前表格后，所有外围加号、行列标记和手柄隐藏。操作层不占用正文空间，不参加打印、导出或分页测量。
- 单元格没有选择小方块。Shift 点击选择矩形范围；Ctrl 点击增减单格选择，macOS 也可用 Command。
- 顶部字母选择列，左侧数字选择行；左上十字点击选整表，长按约 380ms 后拖动到正文中的插入位置。移动前显示落点，Esc 或取消指针操作放弃移动，松开后提交一个可撤销事务。
- 加号插入行列；右键菜单提供前后插入、删行删列、清空内容、合并、拆分、列宽平均分布、可选表头、边框、底色及垂直对齐。
- 不连续选区只对选中的单元格操作。合并仅允许完整矩形；合并保留内联格式，拆分后文字留在左上格。
- 拖动列边界调整相邻列的宽度，总宽保持为正文宽度；边界也支持方向键。普通的左、中、右、两端对齐按钮适用于单元格选区。
- Tab / Shift+Tab 遍历可见单元格，末格 Tab 新增一行；Delete 清空所选内容，删除结构使用菜单。
- 「表格」和「插入」选项卡都可打开插入网格，支持方向键和回车。「插入表格…」可输入精确行列数并选择表头。

## 保存与源码

简单表格保留 GFM 管道语法；本编辑器的扩展属性保存为单元格末尾的专用 HTML 注释。外部 Markdown 阅读器可显示基本网格，但不保证识别这些扩展属性。

```markdown
| 文字<!-- infinite-editor:cell=2;2;0;middle;#eeddff --><!-- infinite-editor:table=0;outer;1;40,60 --> | <!-- infinite-editor:cell=1;1;1;top;none --> |
| --- | --- |
| <!-- infinite-editor:cell=1;1;1;top;none --> | <!-- infinite-editor:cell=1;1;1;top;none --> |
```

`table` 依次表示是否启用表头、边框类型、隔行底色及列宽百分比。`cell` 依次表示跨行数、跨列数、是否为被合并覆盖的占位格、垂直对齐和底色。单元格水平对齐继续使用已有的 `infinite-editor:align` 注释。占位格保留源位置与矩形结构；编辑视图和渲染输出隐藏它们，拆分时恢复。

Rust 渲染器只解析上述限定格式，任意原始 HTML 仍按原有规则转义；合并、列宽与格式在源码和所见即所得之间往返保留。缺少单元格的行会补齐，失效的合并提示回退为普通网格并保留文字。

## 验证

```sh
node web/table_editing.test.js
node web/table_alignment.test.js
npm run build:editor
npm run build:wysiwyg
dx build --web --no-default-features --features web --offline
node scripts/test-file-actions-browser.mjs --tables
node scripts/test-pagination-browser.mjs table table-long-cell table-long-header tables-rendering
cargo test --offline --no-default-features
```

`--tables` 在真实 Dioxus 页面验证操作层显隐、正文尺寸、原生鼠标多选、合并与源码往返、列宽、对齐、长按移动、统一撤销和功能区插入，并输出激活及非激活状态的截图。
