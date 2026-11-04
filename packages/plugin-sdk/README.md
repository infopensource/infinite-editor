# @infinite-editor/plugin-sdk 1.7

本地 SDK 包，提供 `definePlugin` 入口辅助函数及公开 TypeScript 类型。它不包含宿主、浏览器对象或网络实现，运行时能力由编辑器在隔离 VM 内注入。

```js
import { definePlugin } from '@infinite-editor/plugin-sdk';

export const activate = definePlugin(async sdk => {
  sdk.commands.register('inspect', async () => {
    const session = await sdk.document.open();
    await sdk.ui.notify(`当前授权范围：${session.length} UTF-16 单位`);
  });
});
```

独立项目可以通过 `npm install /path/to/infinite-editor/packages/plugin-sdk` 安装本地 SDK。仓库构建器也会将该包名解析到这里，支持直接构建仓库外的插件目录。当前没有发布到公共 npm。

1.1 新增通用对话 UI 节点（`conversation` / `timeline` / `message` / `activity` / `composer`）、`enter` 快捷键、输入 `resetKey` 和 `sdk.ui.getState/setState`。临时界面状态仅存宿主内存，最多 64 KB；重启插件或切换模式可以保留对话，停用、撤权、更新和卸载会清除。使用这些接口的包应声明 `engines.infinite: "^1.1.0"`。

1.2 新增活动栏贡献：侧栏可声明宿主绘制的 `icon`（`puzzle` / `sparkles` / `chart` / `list`），命令位置支持 `sidebar`。管理入口固定存在，启用的插件侧栏拥有独立图标；禁用后自动移除。连接通过宿主设置表单一次保存生效，无需用户管理运行时生命周期。

1.3 新增 `notice` 提示卡和紧凑对话输入：`notice` 支持 label/text/tone/children；输入框自动增长，执行记录保持用户的展开状态，输入法组词期间延迟替换界面。

1.4 新增 `sdk.network.stream(connection, path, body, session, onEvent)`，逐批接收安全过滤后的 SSE JSON 事件。宿主负责连接持久化、取消、背压和凭据遮蔽；插件无法读取持久密钥。启用即授予声明的权限，宿主访问模式仍限制 Chat 的写操作。

1.5 的 `Patch` 支持可选 `at?: number | null`，在 `before: ""` 时以授权范围内的 UTF-16 偏移插入，省略则追加。插入图片等资源会进入宿主审阅并要求本次单独授权；SDK 不提供自行批准的方法。界面树增量更新保留实际控件 DOM，插件无需自行处理流式更新中的焦点与点击。

1.6 新增 `sdk.attachments.read(token)`；token 来自用户发送时的 `ActionPayload.context`，用于读取本条消息的文本或图片附件。未发送的暂存附件不可读取，token 不能跨插件使用。`document.propose` 的返回值现在可以为 `applied:true`（用户在宿主选择自动批准普通修改），此时 `awaiting_user_review:false` 并返回新 revision/length；需要更新读取上下文、清除缓存。风险资源继续逐次审阅。SDK 不提供改变批准偏好的方法。

1.7 新增 `sdk.changes.get/list/show/hide` 和 `UITree {type:"changes", value:changeSetId}`。在任意回复后引用 `document.propose()` 返回的 proposalId，可由宿主显示编辑器原生修改卡片；正文和卡片共享对比数据。SDK 只读/展示当前代次、当前范围的自有记录，应用和精确回退仍为宿主能力。详见 [编辑器修改核心](../../web/changes/README.md)。

1.7.1：`message` 可携带 `attachmentContext: payload.context.token`；宿主从本插件已发送上下文中读取并绘制附件预览。不要把文件名拼接到消息正文，也不要把数据 URL 放进界面树。
