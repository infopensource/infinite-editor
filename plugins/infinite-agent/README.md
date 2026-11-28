# Infinite Agent 插件

独立插件子项目，通过公开 SDK 提供 Chat / Agent、模型工具循环、流式回复和声明式助手界面。插件不导入编辑器宿主实现。

需要 Node.js 20 或更新版本。在此目录执行：

```sh
npm ci
npm test
npm run build
```

输出为 `dist/infinite.ai.infplugin.json`，通过编辑器的插件管理面板安装。无需构建 Dioxus；测试使用模拟 SDK 和模型响应，不连接真实服务。

- `manifest.json`：版本、能力、界面贡献、设置及连接路由。
- `src/index.js`：界面、会话和命令入口。
- `src/agent.js`：文档/文件工具、读取缓存和工具循环。
- `src/completion.js`：模型响应、流式文本与工具参数组装。
- `test/`：插件自己的工具循环和流式响应测试。

安装并启用后，在宿主设置中配置兼容 `/models`、`/chat/completions` 的 HTTPS 服务与模型。Chat 使用只读模式，Agent 通过 SDK 提交修改，权限和批准行为由宿主维护。

发布时同步修改 `package.json` 和 `manifest.json` 的版本。SDK 与构建器通过本地开发依赖使用；复制到独立仓库时，按[子项目说明](../README.md)改用 SDK 的 npm 压缩包并更新锁文件。宿主隔离、凭据代理、权限及真实 Worker 的集成验证仍在根项目。
