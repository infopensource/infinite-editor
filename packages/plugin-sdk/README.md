# @infinite-editor/plugin-sdk 2.0

Infinite Editor 的公开扩展接口。命令、文档、设置、树形侧栏、Webview、插件依赖和生命周期沿用常见编辑器扩展的写法；主页面 DOM、文档审阅和文档包是 Infinite Editor 的额外能力。

```ts
import * as infinite from '@infinite-editor/plugin-sdk';

export function activate(context: infinite.ExtensionContext) {
  context.subscriptions.push(
    infinite.commands.registerCommand('example.hello', () => {
      infinite.window.showInformationMessage('你好');
    }),
    infinite.dom.mount('.ribbon-panel', root => {
      const button = document.createElement('button');
      button.textContent = '我的按钮';
      button.onclick = () => infinite.commands.executeCommand('example.hello');
      root.append(button);
    })
  );
}
```

扩展运行在主页面的 JavaScript 环境，可以访问真实 `window`、`document`、`fetch`，可以使用打包后的界面框架。每个扩展的 SDK 导入绑定到自己的实例，异步操作不会串到其他插件。`context.api` 提供同一套 API，适合依赖注入与测试。`context.subscriptions` 中的资源会在停止、停用、更新或卸载时释放；自行修改 DOM、添加全局监听器时，应注册对应的清理操作。

## 项目与构建

需要 Node.js 20+。SDK 尚未发布到公共 npm，可在本仓库运行 `npm pack ./packages/plugin-sdk --pack-destination /tmp`，在独立项目中安装生成的压缩包。

```json
{
  "name": "hello",
  "publisher": "example",
  "displayName": "示例插件",
  "description": "演示命令和按钮",
  "version": "1.0.0",
  "main": "src/index.ts",
  "engines": { "infinite": "^2.0.0" },
  "scripts": { "build": "infinite-plugin-build" },
  "contributes": {
    "commands": [{ "command": "example.hello", "title": "打招呼" }],
    "menus": { "editor/title": [{ "command": "example.hello" }] },
    "keybindings": [{ "command": "example.hello", "key": "ctrl+shift+h" }]
  }
}
```

执行 `npm run build` 生成 `dist/example.hello.infplugin.json`，在插件管理中安装。构建器读取 `package.json`，支持 JS/TS 入口，打包插件自己的依赖，保留 SDK 导入供宿主注入。包格式版本为 2，包含 CommonJS 入口及 SHA-256 完整性校验。没有独立的 `manifest.json`、沙箱、Worker 或 WASM 引擎。

## 公开接口

完整类型见 [index.d.ts](index.d.ts)。当前实现的范围如下；没有承诺覆盖其他编辑器的全部 API。

| 接口 | 支持范围 |
| --- | --- |
| `commands` | `registerCommand`、`registerTextEditorCommand`、`executeCommand`、`getCommands`；`undo`、`redo`、`setContext`、`workbench.action.showCommands` |
| `window.activeTextEditor` | 当前 Markdown 文档、UTF-16 行列和选区；`edit`、`revealRange`；修改接入原有保存、投影与统一撤销 |
| `workspace` | 当前文档的 `openTextDocument`、`applyEdit`、变更事件；配置读取/更新；工作文件夹 UTF-8 文件读写及目录列表 |
| `window` 界面 | 通知、单选 QuickPick、InputBox、TreeDataProvider、WebviewViewProvider、WebviewPanel、状态栏项、输出通道 |
| `extensions` | `getExtension`、`all`；通过 `activate()` 返回值复用其他插件公开的服务 |
| `context` | `subscriptions`、`globalState`、`workspaceState`、插件身份与 URI、`api` |
| `dom` | 真实页面访问、`mount`、`injectStyle`、`onDidChangePage` |
| `process` | 桌面版 JSON-RPC 后台程序，可用 Python、Rust 等语言实现 |

`Position`、`Range`、`Selection`、`Uri`、`TextEdit`、`WorkspaceEdit`、`Disposable`、`EventEmitter`、`TreeItem` 等也由 SDK 导出。

文档编辑目前以调用时的快照为基础；异步期间文档变化会使旧编辑返回 `false`。请重新获取 `window.activeTextEditor` 后再修改。当前只有一个活动文档和一个选区；工作文件 API 仍遵循工作文件夹范围。桌面使用 WebView，并不自带 Node.js，依赖 `node:fs` 或其他 Node 内建模块的扩展需要改用公开文件接口或后台程序。构建时无法解析的依赖会明确报错。

## 界面贡献与 DOM

`contributes.views` 声明侧栏，`viewsContainers` 可保留分组信息；当前统一使用编辑器左侧活动栏。菜单位置支持 `commandPalette`、`editor/title`、`editor/context`、`view/title`、`toolbar`、`statusBar`。标题栏按钮映射到编辑器工具区；命令面板通过 Ctrl/Cmd+Shift+P 打开。快捷键支持单段组合键及平台覆盖，不支持多段快捷键。`when` 支持布尔上下文、否定、等值比较及 `&&` / `||`；`setContext` 更新插件上下文。

Webview 使用 `acquireInfiniteApi()` 获取 `postMessage`、`getState`、`setState`，与扩展通过消息通信。复杂界面可直接使用 HTML/CSS/JS。迁移已有页面时替换其 API 获取函数名称。

`dom.mount(selector, render)` 在目标被 Dioxus 重建后重新挂载，并清理之前的资源。主页面其他节点也可直接修改；直接修改 Dioxus 管理的节点可能在重渲染时被覆盖。正文内容需要通过编辑接口修改才能进入文档模型、保存与撤销。

## 插件依赖与存储

在 `package.json` 声明 `extensionDependencies: ["publisher.name"]`，宿主会先激活依赖，并明确报告依赖循环或未安装的依赖。扩展导出的 `activate(context)` 返回值就是公开服务。命令、视图默认按需激活；`activationEvents` 支持 `*`、`onStartupFinished`、`onCommand:...`、`onView:...`。

设置通过 `contributes.configuration.properties` 声明；目前支持字符串、布尔值和字符串枚举。`context.globalState` 和 `workspaceState` 持久存储 JSON 值，卸载时清除；当前 `workspaceState` 按插件持久存储，尚未按每个磁盘工作目录分库。

## 文档工具与 Agent 服务

`context.api` 还包含 `ui`、`document`、`network`、`package`、`files`、`changes`、`attachments`、`settings`、`storage`、`events`。这些是应用服务，两个内置插件直接使用它们，保留原有界面和操作行为：

- `document.open/read/selection/outline/propose`：用户选择范围、分段读取、修改审阅与自动批准。
- `network.request/stream`：连接配置、宿主凭据代理及 SSE；凭据不会作为 SDK 返回值提供。
- `ui.render/onAction/getState/setState/notify`：宿主控件和临时对话状态。使用这些控件并不限制插件自行操作 DOM。
- `package.status/list/read/write/delete`、`files.status/list/read/write`：包内与包外文件操作。
- `attachments.read`、`changes.get/list/show/hide`：已发送附件和编辑器原生修改记录。

这些服务的权限、只读模式和批准选择继续生效。页面扩展具有完整页面能力，这些工作流控制不构成针对恶意插件的隔离边界。

使用应用服务时，在 `package.json` 的 `infinite` 字段声明 `permissions`、`panels`、`connections`、`settings`。实际示例见仓库内两个内置插件。

## Python 等语言

无需 JavaScript 入口的后台插件可声明：

```json
{
  "name": "python-tools",
  "publisher": "example",
  "displayName": "Python 工具",
  "version": "1.0.0",
  "engines": { "infinite": "^2.0.0" },
  "infinite": {
    "backend": { "command": "python3", "args": ["-u", "-c"], "script": "main.py" }
  }
}
```

构建器将脚本内容嵌入包中，桌面版启动指定程序，以 stdin/stdout 上的逐行 JSON-RPC 2.0 消息通信。解释器或可执行文件需已安装。也可以在 JS 插件中调用 `process.connect(command, args)`，同时使用主页面界面与其他语言的后台能力。

`process.connect('app:my-backend')` 从编辑器可执行文件所在目录启动 `my-backend`，Windows 自动加上 `.exe`。插件包构建器只打包 JavaScript，这种后台程序随桌面应用目录一起分发。

宿主先发送 `activate`，参数为 `[插件上下文]`。后台可反向请求 `commands.registerCommand`、`ui.onAction`、`events.on`，参数为 `[标识]`；此后宿主向后台发送 `command`、`action` 或 `event`，首个参数为对应标识。`document.*`、`network.*`、`files.*`、`package.*`、`ui.*` 等 JSON 服务可通过相同方法名和位置参数调用；`window.activeTextEditor` 返回文档快照，`textEditor.edit` 接受一组 `{range:{start:{line,character},end:{line,character}},newText}`。

stdout 只用于协议消息，日志写 stderr。需要函数、DOM 对象的接口由 JS 界面部分使用。停止或卸载插件会终止后台程序并取消待处理请求。完整示例见 [Python 工具](../../examples/plugins/python-tools/main.py)。

### 应用文档包纸张主题

在当前文档范围、可修改模式下，具备 `package.read` 和 `package.write` 权限的插件可以使用以下接口。主题对象与第 1 版 `.ietheme` 字段对应，`margins_mm` 按上、右、下、左指定四边毫米数，优先于统一的 `margin_mm`。

```js
const info = await sdk.package.status();
if (info.available && info.layout && sdk.package.applyTheme) {
  const { version } = await sdk.package.read(info.layout);
  const result = await sdk.package.applyTheme(info.layout, {
    version: 1, id: 'sample', name: '示例主题',
    style: { paper: 'a4', language: 'chinese', font: 'cjk-serif',
      heading_font: 'cjk-sans', margins_mm: [25, 20, 25, 35] },
  }, version);
}
```

这是完整主题替换，省略的样式字段采用主题默认值。宿主保留其他布局设置，按包内写入策略审批并检查版本。仅 `result.applied === true` 表示已应用到内存，保存文档后才会落盘。
