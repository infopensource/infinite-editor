# 表格编辑

表格操作已经接入正式 Dioxus 编辑器的所见即所得视图，使用 ProseMirror 文档、编辑事务、统一撤销和现有文档保存。`previews/table-editing` 仅保留早期交互原型。

## 操作

- 功能区的「表格」选项卡集中提供插入、行列操作、合并拆分、平均列宽、对齐、边框和底色。所见即所得视图中的选区决定哪些编辑命令可用。
- 点击单元格编辑；离开当前表格后，所有外围加号、行列标记和手柄隐藏。操作层不占用正文空间，不参加打印、导出或分页测量。
- 单元格没有选择小方块。Shift 点击选择矩形范围；Ctrl 点击增减单格选择，macOS 也可用 Command。
- 顶部字母选择列，左侧数字选择行；左上十字点击选整表，长按约 380ms 后拖动到正文中的插入位置。移动前显示落点，Esc 或取消指针操作放弃移动，松开后提交一个可撤销事务。
- 加号插入行列；右键菜单提供前后插入、删行删列、清空内容、合并、拆分、列宽平均分布、可选表头、边框、底色及垂直对齐。
- 不连续选区只对选中的单元格操作。合并仅允许完整矩形，按从上到下、从左到右的顺序保留单元格内的段落、列表和格式。拆分后内容留在左上格。
- 拖动列边界调整相邻列的宽度，总宽保持为正文宽度；边界也支持方向键。普通的左、中、右、两端对齐按钮适用于单元格选区。
- Tab / Shift+Tab 遍历可见单元格，末格 Tab 新增一行；Delete 清空所选内容，删除结构使用菜单。
- 将光标放在要从下一页开始的行，点击「表格 → 行前分页」。再次点击取消，也可在单元格右键菜单操作。跨行合并格保持完整，可在合并区域的第一行前设置分页。无缝模式保留分页点，切回分页布局后生效。
- 单元格内 Enter 新起一段，Shift+Enter 在当前段落内换行。选中单元格里的段落后，可用「开始」选项卡的列表按钮编辑列表。
- 「表格」和「插入」选项卡都可打开插入网格，支持方向键和回车。「插入表格…」可输入精确行列数并选择表头。

## 保存与源码

矩形表格优先使用 Markdown 管道语法。无表头、行前分页、列宽和单元格样式通过表格内的扩展注释保存。合并格、多段落、列表及其他需要保留块结构的单元格使用 HTML 表格块。在 Markdown 源码中，表格内部用 HTML 标签，表格前后留空行，标签之间无需插入空行。

```markdown
<table>
<tbody>
<tr><td rowspan="2"><p>结论</p><ul><li>依据一</li><li>依据二</li></ul></td><td>附注一</td></tr>
<tr><td>附注二</td></tr>
<tr data-table-page-break-before="true"><td>续页结论</td><td>续页附注</td></tr>
</tbody>
</table>
```

旧文档的 `infinite-editor:table`、`infinite-editor:cell` 和单元格对齐注释继续可读。编辑后会按表格实际结构写回。预览只渲染允许的表格标签、属性和样式，其他原始 HTML 按 Markdown 的转义规则处理。PDF 分页将一个跨行合并组视为一个整体。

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
