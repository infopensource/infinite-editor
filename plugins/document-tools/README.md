# 文档工具插件

独立插件子项目，提供文档统计、大纲与行尾空白清理建议，不使用 AI 或网络。

需要 Node.js 20 或更新版本。在此目录执行：

```sh
npm ci
npm test
npm run build
```

输出为 `dist/example.document-tools.infplugin.json`，通过编辑器的插件管理面板安装。无需运行或构建 Dioxus 宿主。

- `manifest.json`：插件 ID、版本、权限、命令和侧栏贡献。
- `src/index.js`：通过公开 SDK 注册行为和声明式界面。
- `test/`：使用 SDK 替身验证分段读取、统计、变更通知及清理建议。

清理仅移除单个行尾空格或制表符，保留 Markdown 硬换行；修改通过 `document.propose` 提交宿主审阅。发布时同步修改 `package.json` 和 `manifest.json` 中的版本，再重新构建。

SDK 与构建器是开发依赖，仓库内使用 `../../packages/plugin-sdk`。复制到独立仓库时，按[子项目说明](../README.md)改用 SDK 的 npm 压缩包并更新锁文件。
