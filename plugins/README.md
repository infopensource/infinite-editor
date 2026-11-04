# 独立插件源码

此目录只包含插件包，不属于编辑器宿主。每个子目录都可以单独构建、安装、启停、卸载和升级。

- `infinite-agent`：Chat / Agent、模型工具循环及声明式助手界面。
- `document-tools`：无 AI、无网络的统计、大纲与空白清理示例。

```sh
node scripts/build-plugins.mjs plugins/document-tools
```

生成的 `assets/plugins/example.document-tools.infplugin.json` 可从编辑器插件管理面板安装。第三方插件使用相同的 `manifest.json` 与 `src/index.js` 约定；构建器接受仓库外的目录，不需要修改宿主源码。

完整包格式、SDK、权限、生命周期及安全边界见 [插件系统文档](../web/plugins/README.md)。
