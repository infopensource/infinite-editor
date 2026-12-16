# Infinite Agent 插件

独立插件子项目，通过公开 SDK 提供 Chat / Agent、模型工具循环、流式回复和声明式助手界面。插件不导入编辑器宿主实现。

需要 Node.js 20 或更新版本。在此目录执行：

```sh
npm ci
npm test
npm run build
```

输出为 `dist/infinite.ai.infplugin.json`，通过编辑器的插件管理面板安装。无需构建 Dioxus；测试使用模拟 SDK 和模型响应，不连接真实服务。

- `package.json`：版本、能力、界面贡献、设置及连接路由。
- `src/index.js`：界面、会话和命令入口。
- `src/agent.js`：文档/文件工具、读取缓存和工具循环。
- `src/completion.js`：模型响应、流式文本与工具参数组装。
- `test/`：插件自己的工具循环和流式响应测试。

安装并启用后，在宿主设置中配置兼容 `/models`、`/chat/completions` 的 HTTPS 服务与模型。Chat 使用只读模式，Agent 通过 SDK 提交修改，权限和批准行为由宿主维护。

有选中文字时，Agent 本轮只读取和修改选区内的正文。要处理全文，请先单击正文取消选区，并将访问范围设为「当前文档」。

对话会自动保存在本机。点击助手顶部的「＋」新建会话，使用旁边的下拉框按首条消息选回历史会话，重新打开编辑器也能继续。切换会话会停止当前生成。文本记录可以恢复，附件在本次打开编辑器期间可用。

桌面版可以使用 Rig 0.47.1 执行模型和工具的轮次。运行下面的命令构建后台，随后把生成的 `rig/target/release/infinite-agent-rig` 放到编辑器可执行文件所在目录。Windows 使用 `infinite-agent-rig.exe`。这个程序随桌面应用目录一起分发，插件的 JSON 安装包仍可以单独分发。

```sh
rustup toolchain install 1.100.1 --profile minimal
npm run build:rig
```

`执行引擎` 默认为 `auto`。桌面版找到后台程序时使用 Rig，否则使用 JavaScript。选择 `rig` 可以在缺少后台时提示错误，选择 `javascript` 可以始终使用原有执行方式。Web 版使用默认设置即可。已有工具、模型连接、流式草稿、文档修改审阅和撤销仍通过 SDK 运行。

后台每次只运行一个任务，结束、失败或失去文档会话时退出。单条后台请求及本轮累计模型和工具内容分别限制在 1 MiB，并保留 8 轮模型请求、32 次工具调用的上限。构建默认使用一个 Cargo job。

用真实 Rig 后台和模拟模型重复执行 Agent 合同测试（在插件目录运行）：

```sh
INFINITE_AGENT_RIG_TEST_BINARY="$PWD/rig/target/release/infinite-agent-rig" node test/agent.test.js
```

发布时修改 `package.json` 的版本。SDK 与构建器通过本地开发依赖使用；复制到独立仓库时，按[子项目说明](../README.md)改用 SDK 的 npm 压缩包并更新锁文件。宿主接口、凭据代理、权限及真实页面运行时的集成验证仍在根项目。
