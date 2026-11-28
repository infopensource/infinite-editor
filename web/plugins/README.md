# Infinite Editor 插件系统 2.0

插件采用 `package.json` 贡献声明、`activate(context)` 生命周期和公开 SDK，运行于主页面 JavaScript 环境。完整接口、迁移写法、DOM 和跨语言协议见 [SDK 文档](../../packages/plugin-sdk/README.md)。

## 用户操作

插件管理的位置、安装方式、启停、侧栏入口和配置方式保持一致。文档工具继续提供统计、大纲和可撤销的空白清理。Infinite Agent 继续提供 Chat / Agent、模型选择、Tavily 搜索、流式回复、思考摘要、附件、待发送队列和可重试错误。

文档修改仍使用编辑器原生审阅、差异卡片与统一撤销；用户可选择自动批准普通修改，新增图片和 HTML 等资源继续单独审阅。Chat 保持只读。包内附件修改随文档保存，包外文件操作保留原有授权和版本检查。

## 自动迁移

第一次启动新系统时，从旧注册表读取安装记录，与随应用分发的新包按 ID、能力声明、版本和旧包完整性匹配。匹配成功后替换包数据，保留启用状态、单独关闭的权限、设置、连接地址、凭据、自动批准偏好及卸载标记。迁移直接持久化新格式，旧代码不会执行。插件 ID 和各项存储键保持稳定。

旧的外部代码包必须由作者使用 SDK 2.0 重新构建；宿主不再包含旧代码运行器。无法自动匹配的包明确报告不兼容。卸载标记继续阻止内置插件自动重装。

## 实现结构

- `extension_runtime.js`：每次激活创建独立模块作用域，将 SDK 导入绑定到本插件；取消和清理生命周期。
- `extension_api.js` / `extension_document.js`：命令、文档编辑、配置、插件间服务与公开类型适配。
- `extension_views.js` / `workbench.js`：树形侧栏、自定义 Webview、主页面 DOM、工具栏、菜单和快捷键。
- `extension_backend.js` 与 Rust `process.rs`：其他语言后台程序的双向 JSON-RPC。
- `host.js`：应用服务、文档会话、修改审阅、附件、流式连接和状态管理。
- `registry.js`：包校验、数据迁移、安装更新、启停与卸载。
- `panel.js` / `ui.js` / `settings.js`：现有插件界面、配置和对话控件。
- `connections.js` / `secrets.js` / 原生适配：网络连接、凭据与桌面文件能力。

`plugins.bundle.js` 是唯一插件宿主脚本；可执行插件按数据包加载。旧 QuickJS/Worker/WASM 引擎、启动代码、引擎资源和依赖已移除。宿主服务调用仍对参数和结果制作快照，防止异步操作意外共享可变请求数据。

## 构建与验证

```sh
npm run build:plugins
npm run test:plugins
node --test web/*.test.js
cargo test --offline
npm run test:plugins-browser
/usr/bin/python3 scripts/test-plugins-ui-webkit.py
```

测试覆盖现有两个插件的功能、流式请求、附件、修改审阅、撤销、包操作与卸载重启；新系统另外验证公开 API、Unicode 编辑、跨插件调用、依赖循环、DOM 重新挂载、资源清理、自动数据迁移和其他语言后台协议。WebKit 脚本检查桌面引擎中的真实插件界面。

真实模型联调仍使用 `scripts/test-plugins-live.mjs`，凭据从 `INFINITE_PLUGIN_API_KEY` 读取；测试只使用合成文档，不会自动应用提案。
