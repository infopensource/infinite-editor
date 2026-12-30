# 独立插件子项目

每个插件都有自己的 `package.json`、`package-lock.json`、测试、构建输出和说明文档。它们不是 npm workspace，不依赖根项目的安装或宿主源码；运行时只使用公开 SDK。

- [`infinite-agent`](infinite-agent/README.md)：Chat / Agent、模型工具循环及声明式助手界面。
- [`references`](references/README.md) 提供文献录入、离线 CSL 排版、参考文献生成与引注检查。
- [`document-tools`](document-tools/README.md)：无 AI、无网络的统计、大纲与空白清理示例。

需要 Node.js 20 或更新版本。在任一插件目录执行：

```sh
cd plugins/document-tools
npm ci
npm test
npm run build
```

安装包写入各项目的 `dist/<manifest.id>.infplugin.json`，可直接通过编辑器插件管理面板安装。构建器来自 SDK，执行完整清单、大小限制与 SHA-256 校验；`package.json` 是版本、入口和贡献声明的唯一来源。

仓库内通过 `file:../../packages/plugin-sdk` 使用本地 SDK；`.npmrc` 将它作为普通包安装，包含构建依赖，不借用根目录的 `node_modules`。需要拆到另一个仓库时，可先在本仓库执行 `npm pack ./packages/plugin-sdk --pack-destination /tmp`，再在新插件仓库用 `npm install --save-dev /tmp/infinite-editor-plugin-sdk-2.0.0.tgz` 替换本地依赖，提交更新后的锁文件。SDK 尚未发布到公共 npm。

根目录仍提供批量构建与测试：

```sh
npm ci
npm --prefix plugins/references ci
npm run build:plugins
npm run test:plugins

# 只构建并收集一个插件，或仓库外的插件目录。
node scripts/build-plugins.mjs plugins/document-tools
```

批量构建先生成各插件的 `dist/`，再收集到 `assets/plugins/` 并更新可选内置插件目录。指定单个插件时不覆盖目录索引。宿主浏览器/Worker 的构建仍在根项目；宿主集成测试留在 `web/`。根项目测试使用根目录安装的 SDK，批量构建前也要安装文献插件自己的依赖。

完整包格式、SDK、权限、生命周期及安全边界见 [插件系统文档](../web/plugins/README.md)。
