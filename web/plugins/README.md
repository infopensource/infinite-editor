# Infinite Editor 插件系统 1.7

这是通用的可执行插件系统。编辑器宿主不包含 AI 的提示词、模型适配、工具循环或界面；这些功能位于独立的 [`plugins/infinite-agent`](../../plugins/infinite-agent) 包。另一个 [`plugins/document-tools`](../../plugins/document-tools) 包只通过公开 SDK 提供统计、大纲和可撤销的空白清理，无需 AI 或网络。

左侧活动栏的 **插件管理** 是固定入口，与资源管理器、大纲及各个插件入口分开。管理视图按列表展示已安装插件，支持搜索；点击每项齿轮展开权限、连接、更新和卸载操作。初次启动会安装两个可选内置包，均默认禁用、无授权。启用时一次授予插件清单声明的能力，无需再逐项勾选；之后可以在详情中单独关闭权限。启用后，插件声明的侧栏图标立即出现；禁用或卸载后图标立即移除。所有包均可卸载，包括 AI；卸载状态跨重启保留，不会因可选内置目录而重新安装。管理面板可以重新安装目录中的包，也可以安装本地 `.infplugin.json` 文件。

## 架构与边界

```mermaid
flowchart TD
  Editor[编辑器与统一撤销历史] <--> API[宿主 API / 文档会话 / 修改审阅]
  Manager[插件管理与贡献点] --> Registry[包验证 / 注册表 / 生命周期]
  Registry --> Worker[每插件独立 Worker]
  Worker --> VM[QuickJS WASM / 内存与 CPU 限制]
  VM --> SDK[版本化 SDK / JSON RPC]
  SDK --> API
  SDK --> Broker[宿主连接代理 / 会话凭据]
  VM --> Agent[独立 AI 包]
  VM --> Tools[独立文档工具包]
```

- `manifest.js`：转出 SDK 的共享插件包格式、清单、API 版本兼容、贡献点和 SHA-256 校验；独立构建器使用同一实现。
- `registry.js`：安装、更新、卸载、启停、授权、可选内置目录的卸载标记。没有保留 AI ID。可选目录由构建器从 `plugins/*/manifest.json` 发现，生成 `assets/plugins/catalog.json`，宿主只读取目录数据，不硬编码包名。
- `host.js`：插件生命周期、按身份和代次校验 RPC、文档会话、提案、事件、存储和任务撤销。
- `sandbox.js` / `worker.js` / `runtime.js`：QuickJS 隔离执行与 Worker 消息通道。
- `sdk/bootstrap.js`：注入 QuickJS 的公开 SDK，不包含浏览器或原生对象。
- `ui.js` / `panel.js`：宿主渲染声明式界面、设置、命令、侧栏和可信修改审阅。
- `manager.js` / `icons.js`：安装列表、搜索、权限详情、通用活动栏图标。
- `sidebar_bridge.js`：只向 Dioxus 工作区请求打开/关闭视图；工作区拥有侧栏选择状态。
- `connections.js` / `transport.js`：用户配置的 HTTPS JSON 连接、凭据代理和 Web 网络适配。
- Rust `src/components/word/plugins/host.rs`：Dioxus 挂载、可选包目录、桌面 HTTPS 网络适配；同目录的 `credentials.rs` 和 `files.rs` 负责原生凭据和文件能力。

`editor.bundle.js` 不导入插件或 AI 代码。`plugins.bundle.js` 是独立宿主入口；`plugin-worker.bundle.js` 只包含执行引擎和 SDK。AI 的可执行代码以包文件的数据形式加载，只在 QuickJS 中求值，既不作为页面脚本运行，也不直接传给浏览器的 `eval` / `Function`。

## 使用 AI 插件

1. 在左侧 **插件管理** 中启用 **Infinite Agent**，其声明的读取、网络和修改建议权限会自动开启。Chat 仍由宿主强制只读；只有 Agent 模式可以提出修改，最终应用仍由用户确认。
2. 点击活动栏中独立的 **Infinite Agent** 图标，打开其视图。点击顶部 **连接与插件设置**，填写 HTTPS 基地址及 API 密钥，在“模型选择”中获取 API 模型列表并选择模型，点击 **保存并应用**，配置即生效。编辑表单不会中断当前任务；保存时才提交配置并安全切换连接。
3. 默认 **Chat · 只读 / 当前文档**，空文档也可以直接创作；需要局部处理时选择 **仅选区**。选择 **Agent · 可修改** 后才能提出修改。
4. 对话和文档工具在插件侧栏中运行；每轮修改卡片保留在对应回复之后，并与正文原生修改视图联动。默认逐次审阅；也可在输入区选择自动批准普通修改，新增外部资源仍需本次手动授权。

AI 包当前版本为 **1.9.0**。内置目录里能力声明未变化的更新会自动保留启用状态及现有授权；只有增加权限或改变网络能力的更新才需要重新启用。旧版已启用但尚未按新策略授权的记录会迁移到启用即授权的策略；之后显式关闭的权限会保留。默认连接为 `https://api.yhlxj.ai/v1`，默认模型为 `gpt-6.1-sol`。密钥不包含在源码或安装包中。密钥框支持直接粘贴 `newapi_channel_conn` JSON，宿主会解析连接地址和会话密钥。

侧栏以增量 DOM 更新流式内容，保留原输入框、按钮、鼠标按下目标、焦点、选区、展开状态和宿主访问菜单。输出中仍可输入、点击停止或将后续消息加入待发送队列；最多 3 条、约 18000 字符，支持清空队列。模型响应结束后按序执行；失败或文档发生变化时保留队列并等待用户继续。队列及对话只在本插件临时内存中保存。

执行过程从请求开始就默认折叠，标题实时显示当前阶段，展开后看到读取范围、标题数量、修改摘要及工具成功/失败情况。只显示服务实际提供的思考摘要（兼容 `reasoning_summary` / `reasoning_content`），不虚构内部思考；摘要也经过凭据遮蔽。

宿主审阅以当前文档文件名和行号定位每处修改，支持“对比 / 修改前 / 修改后 / 并排”切换，删除行红色、插入行绿色；生成过程中切换不重置选项、授权或展开状态。修改卡片跟随各轮回复保留；编辑器核心另保留最多 32 组修改记录，应用为可整组撤销的一次事务。能力目前只开放当前编辑文档，没有任意磁盘文件读写或终端权限。

侧栏使用固定底部输入区、可滚动消息时间线、欢迎页快捷任务、默认折叠的工具执行记录和修改差异。输入框从两行开始随内容增长，模式、范围、模型及发送按钮放在同一工具栏；访问菜单由宿主绘制，深色主题没有白底原生下拉框。错误只显示一张可重试提示卡，重试不清空已输入的下一条草稿。**Enter** 发送，**Shift+Enter** 换行，中文输入法组词时不会误发。任务开始立即显示用户消息和等待状态；通过 SSE 实时显示文本和文档草稿，执行记录随工具调用更新；只有完整接收并校验的工具参数才能执行。流中断时保留可见草稿，禁止执行截断的修改参数。模型的 Markdown 通过宿主安全渲染，HTML、图片和链接不会变成可执行或自动联网内容。顶部 **+** 新建会话，右边界可拖动调整侧栏宽度。文件、大纲、管理和插件视图在同一左侧栏内切换，不再同时占用两侧空间；切回资源管理器或文件页面不会销毁插件会话。再次点击当前插件图标可以收起侧栏。

Chat / Agent 标签由插件清单贡献，但访问模式和范围由宿主控件维护。插件不能通过 RPC 改变这些选择。即使伪造写工具，读取模式的文档会话仍无法提出修改。插件 SDK 不提供应用或确认方法，模型也不能确认自己的建议。

AI 使用兼容 `/models` 和 `/chat/completions` 的服务。基地址应包含提供方要求的路径，例如 `https://example.com/v1`；模型必须支持文本和工具调用。当前 AI 包不适配仅支持 Responses API 的服务。桌面通过 Rust 连接，无浏览器 CORS 限制；Web 提供方须允许页面来源的 CORS。

**停止任务** 销毁该插件的运行时、取消网络请求和提案，然后重新建立空的工具上下文，以便继续输入；可见对话和未发送草稿保留。**删除已保存的密钥** 删除该插件的持久凭据。关闭侧栏保留插件会话；停用、改权限或更新包会撤销旧运行时能力，但保留连接配置与密钥；卸载会同时删除该插件的持久凭据。换文档、改变访问模式或范围会使旧文档会话、网络结果与修改建议失效；旧工具上下文不会继续提交给模型。

1.3 的工具循环使用严格 JSON Schema（所有属性显式列入 required，可选读取参数允许 null），请求关闭并行工具调用；协议依据 [OpenAI 官方工具调用文档](https://developers.openai.com/api/docs/guides/function-calling)。兼容网关对无参/默认读取返回空字符串、省略参数或对象参数的情况，仅进行结构化归一化；不会修复任意非空无效 JSON，也不会替模型补齐写入参数。相同读取在本轮内缓存，重复读取后要求给出最终回答；两次无效工具参数后停止，不再持续消耗请求。文档变化会使本轮失效。网络超时不会自动重发；用户可以停止或在错误卡中重试。

## 包格式与构建

插件源码目录包含 `manifest.json` 和 `src/index.js`，入口导出 `activate(sdk)`，可选导出 `deactivate()`。插件通过自己的 `activate` 注册行为，无需修改编辑器源码。公开 SDK 包及 TypeScript 类型在 [`packages/plugin-sdk`](../../packages/plugin-sdk)；`definePlugin` 为入口提供类型约束，宿主在运行时注入实际能力。

```sh
# 生成两个可选内置包和宿主、Worker 资源
npm run build:plugins

# 为任意独立插件目录生成安装包
node scripts/build-plugins.mjs /path/to/my-plugin

# 在插件子项目内单独安装、测试和构建，无需宿主依赖。
cd plugins/document-tools
npm ci
npm test
npm run build
```

SDK 构建器将源码及其依赖打包为一个 IIFE，在插件项目内生成 `dist/<id>.infplugin.json`；根目录构建器另外收集到 `assets/plugins/<id>.infplugin.json`，批量构建时更新可选内置目录。该 JSON 包包含格式版本、清单、入口代码和 SHA-256；大小上限 768 KB，入口源码上限 256 KB。SDK 的运行时能力由宿主注入，构建工具与校验器不会随运行时入口打进插件。每个子项目的依赖、测试及迁出说明见 [plugins/README.md](../../plugins/README.md)。

```json
{
  "apiVersion": 1,
  "id": "example.word-count",
  "name": "字数统计",
  "version": "1.0.0",
  "description": "不依赖 AI 的文档统计插件",
  "engines": { "infinite": "^1.2.0" },
  "permissions": ["document.read"],
  "commands": [{
    "id": "count", "title": "统计字数", "panel": "summary",
    "permissions": ["document.read"], "locations": ["sidebar", "menu"]
  }],
  "panels": [{ "id": "summary", "title": "文本统计", "icon": "chart" }],
  "settings": [],
  "connections": []
}
```

```js
export async function activate(sdk) {
  sdk.commands.register('count', async () => {
    const session = await sdk.document.open();
    const firstPage = await sdk.document.read(session.id, 0, 16000);
    await sdk.ui.render('summary', {
      type: 'text',
      text: `授权范围总长度：${firstPage.total}（UTF-16 单位）`,
    });
  });
  await sdk.ui.render('summary', { type: 'text', text: '通过菜单运行统计命令。' });
}
```

清单支持命令、菜单/活动栏位置、侧栏及访问模式、字符串/布尔/枚举设置、命名网络连接和精确路由。设置由宿主渲染，不允许任意 HTML 或样式。API 当前为 `1.9.0`，`engines.infinite` 使用同主版本的最小兼容声明，例如 `^1.0.0`。更新同一 ID 必须提高版本；能力声明相同的更新保留启用与授权状态；扩大的能力声明不会静默继承授权。

侧栏清单可选 `icon: "puzzle" | "sparkles" | "chart" | "list"`，未指定时使用通用图标。图标由宿主绘制，不接受插件提供的 SVG、URL 或 HTML。命令 `locations: ["sidebar"]` 声明该侧栏打开时运行的默认命令；旧 `toolbar` 声明兼容映射到活动栏，不再在顶栏放按钮。图标生成没有 AI ID 特例。

包校验用于发现损坏或替换，不是发布者身份签名。本版本通过用户明确安装本地包分发，没有在线市场、发布者证书或自动更新服务。旧版 JSON 提示词模板不作为代码插件加载，旧授权也不会自动迁移。

## SDK 1.7

接口全部为异步 JSON RPC，只有注册函数和 `context` 在插件 VM 内同步执行。每次宿主调用都按闭包绑定的插件身份、运行时代次、授权及文档版本校验，不接受插件传入其他插件 ID。

| 接口 | 作用与权限 |
| --- | --- |
| `sdk.context` | 冻结的插件 ID、API 版本、当前侧栏、模式、访问级别与范围，不含文档或密钥 |
| `sdk.commands.register(id, handler)` | 注册清单已声明的命令处理器；由宿主检查命令权限 |
| `sdk.ui.onAction(id, handler)` | 注册插件界面操作，收到 `{values}` 表单数据 |
| `sdk.ui.render(panel, tree)` | 渲染本插件已声明侧栏的界面树 |
| `sdk.ui.getState()` / `setState(value)` | 本插件 64 KB 临时界面状态，仅内存，跨运行时重启保留；撤权、启停、更新和卸载清除 |
| `sdk.ui.notify(message)` | 在宿主状态区显示插件提示 |
| `sdk.document.open()` | 建立当前用户授权范围的文档会话；需要 `document.read` |
| `sdk.document.read(id, offset, length)` | 分段读取，每次最多 16000 UTF-16 单位 |
| `sdk.document.selection(id)` | 读取会话范围内的选区 |
| `sdk.document.outline(id)` | 读取会话范围内的标题和偏移 |
| `sdk.document.propose(id, summary, edits)` | 提出修改；要求 `document.propose` 及用户选择的可建议模式 |
| `sdk.network.stream(connection, path, body, session, onEvent)` | 受限 SSE 流，按插件/文档会话绑定、分批传递、背压限制，停止时取消 |
| `sdk.network.request(connection, path, method, body, session?)` | 访问清单精确声明的连接路由；需要 `network`，密钥由宿主注入 |
| `sdk.settings.get()` | 读取本插件清单声明的非敏感设置 |
| `sdk.storage.get(key)` / `set(key, value)` | 需要 `storage`，按插件隔离，合计 64 KB / 128 个键 |
| `sdk.events.on(name, handler)` | 订阅 `document.changed`、`proposal.applied`、`proposal.discarded`，返回取消订阅函数 |

文档会话返回随机标识、范围长度和相对选区，不直接返回全文。`propose` 的补丁是 `[{before, after}]`；`before` 在授权范围内必须精确、唯一匹配。空字符串默认末尾追加，也可加 `at` 指定授权范围内的 UTF-16 插入偏移（选区范围从 0 计数），例如 `[{before:"", after:"新内容", at:8}]`。宿主拒绝重叠、相邻、Unicode 拆分和过大修改。图片及惰性 HTML 可以提出建议，宿主从最终 Markdown AST 比较新资源，包括被修改的引用定义；预览只显示文本，不请求资源。应用时需用户在宿主勾选“本次允许这些资源”，授权只针对当前建议，插件无权自行授权。HTML 保留为源码，不执行脚本；可执行脚本、危险协议和本地文件读取始终拒绝。确认应用时再次验证快照、范围、资源和权限，以一个隔离事务提交到已有撤销历史。用户在输入区选择“自动批准”后，后续普通修改由宿主自动应用并保留差异和撤销记录；Chat 始终只读，新增图片和 HTML 仍需单独批准。自动批准时宿主更新发起者的会话快照，让同一任务继续；其他插件的旧快照仍失效。

界面树支持 `stack`、`row`、`text`、`heading`、`pre`、`button`、`input`、`textarea`、`select`、`details`，以及通用 `conversation`、`timeline`、`message`、`activity`、`composer` 对话布局、`changes` 记录引用，以及 `notice` 提示卡。`notice` 使用 `label`、`text`、`tone` 和 `children`（如重试按钮），不接受 HTML。`conversation` 根节点按顺序包含 `timeline` 和 `composer`，宿主把自己的访问控件与修改审阅接入对应位置。不支持脚本、HTML、URL、图片、任意 CSS 或 DOM 访问。每次渲染最多 250 个节点、12 层、120000 字符。按钮指定 `action`，输入控件指定唯一 `id`；按钮可声明 `shortcut: "mod-enter"` 或 `"enter"`；禁用、长按、Shift+Enter 和输入法组词不触发发送。输入控件默认保留草稿和焦点，插件通过改变 `resetKey` 显式清空输入。消息 `role` 可为 `user` / `assistant` / `system`，执行节点 `status` 可为 `running` / `complete` / `error`。

网络连接只开放 HTTPS JSON 的 GET/POST 和声明路由上的 POST SSE 流，且必须匹配清单声明的路径和方法。宿主按用户配置的基地址拼接路径；插件不能指定任意 URL、请求头、凭据、Cookie 或重定向。网络服务凭据由宿主持久存储并在需要时载入私有内存；SDK、插件设置和包无法读取。宿主会遮蔽普通响应及跨流式文本块反射的明文凭据。流式解析依照 [Chat Completions streaming events](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events)，按索引拼接完整工具调用。

## 生命周期、取消与隔离

状态为 `inactive → activating → active`，激活或运行时失败进入 `faulted`，普通命令异常会返回错误。命令和侧栏按需激活，执行引擎也按需加载；即使目录为空或引擎资源不可用，插件管理仍能独立打开。停用、卸载、权限调整、访问模式调整和更新都销毁运行时，递增代次、撤销文档会话与提案、取消网络和清理界面。旧代次的 RPC 和迟到结果被拒绝。每次激活使用新的 VM，不复用旧工具状态。唯一显式保留的是 `ui.setState` 提交的本插件临时界面数据，不包含宿主文档会话或权限；停用、权限调整和更新仍会清除它。

`deactivate()` 在能力撤销后获得最多 100 ms 的退出窗口，不能继续调用宿主；宿主资源清理由宿主完成，不依赖插件正确退出。注册命令、界面和订阅随运行时销毁自动释放。卸载还会删除该插件的设置和独立存储，保留一个用于阻止自动重新安装的目录标记。

每插件使用独立 Worker 与独立 QuickJS WASM 引擎。插件没有 `window`、`document`、`fetch`、`Worker`、`process` 或宿主函数对象；即使调用 VM 内的 `eval` / `Function`，得到的仍然是 VM 自己的全局环境。仅使用 Worker 不能提供这样的网络和对象隔离，因此代码不在 Worker 的浏览器全局中直接执行。

默认限制：每插件 VM 堆 32 MiB、栈 256 KiB；每次同步执行 / Promise 任务批次 CPU 时间 100 ms，单批最多 1000 个微任务；最多同时激活 4 个插件。宿主每插件每秒最多 128 次 RPC、4 个命令/事件及 4 个网络请求（桌面原生通道另有全局 4 请求上限）；单命令最长约 15 分钟。普通 HTTPS JSON 请求最长 60 秒；流式请求总预算 5 分钟，等待数据最长 2 分钟。请求约 600 KB、响应 2 MiB。流式缓冲限制为 64 个事件 / 256 KB，分批交付，避免慢插件积压内存。宿主不提供文件系统、终端、任意原生代码或资源操作能力。

此边界面向不可信插件代码和模型输出；不保护已被入侵的宿主、浏览器扩展或操作系统。桌面版通过 [keyring](https://docs.rs/crate/keyring/3.6.3) 使用操作系统凭据库：Linux Secret Service、macOS Keychain、Windows Credential Manager。非敏感配置与插件状态由固定 WebView profile 保存。Web 版密钥使用不可导出 AES-GCM CryptoKey 加密后存入 IndexedDB，不写入 localStorage。连接绑定为加密附加数据；密钥环锁定或浏览器安全存储不可用时，保存操作明确返回错误，不伪报成功。

## 存储与验证

- 包、启停和授权：`infinite-editor.plugins.v2`。
- 非敏感设置和连接基地址：`infinite-editor.plugin-config.<id>`。
- 显式授权的独立存储：`infinite-editor.plugin-data.<id>`。
- 操作记录仅保留本次会话的最近 100 项，只记录插件身份和动作，不记录文档、密钥或网络正文。

```sh
npm run build:plugins
node --test web/*.test.js
cargo test --offline
npm run test:plugins-browser
# Linux 上可选的桌面引擎检查
/usr/bin/python3 scripts/test-plugins-webkit.py
/usr/bin/python3 scripts/test-plugins-ui-webkit.py
```

自动测试包含包完整性与升级撤权、API 兼容、VM 的 DOM/网络/构造器逃逸尝试、CPU 与内存限制、跨插件隔离、只读模式伪造写请求、过期任务、路由与凭据隔离、存储配额、修改确认及统一撤销。浏览器回归使用真实 Dioxus 页面、真实隔离 Worker 和模拟网络服务，并验证卸载 AI 后非 AI 插件、管理界面及重启继续工作。

真实服务联调脚本为 `scripts/test-plugins-live.mjs`，从 `INFINITE_PLUGIN_API_KEY` 环境变量读取凭据，可选 `INFINITE_PLUGIN_BASE` 和 `INFINITE_PLUGIN_MODEL`。它仅使用脚本内合成文档，验证独立 AI 包能否通过 SDK 读取并提出修改，不会自动应用提案。`INFINITE_PLUGIN_LIVE_MODE=chat` 改为只读分析；`novel` 验证空文档小说创作。输出各次请求耗时、首字节时间、流式预览、草稿长度和工具错误数量。

## 输入区附件与批准方式（1.6）

输入区的 **＋** 提供“添加文件或图片”“引用当前选区”“引用当前文档”。支持 UTF-8 文本、Markdown、常用代码/配置、CSV 及 PNG/JPEG/WebP；不支持的二进制文档会提示先导出为文本。图片在本地缩放并重新编码为 JPEG，不保留原图片的元数据；单文件上限 8 MiB、单文本 24000 字符、每条消息最多 4 个附件，总编码体积 320 KB。附件显示可移除的标签/图片缩略图，支持粘贴图片，以及不输入文字直接发送。

选择附件仅暂存在宿主内存，不发送模型、不授予插件读取能力。点击发送后宿主签发本插件专属的随机上下文 token，经动作参数 `context: {token, attachments}` 传入，插件用 `sdk.attachments.read(token)` 读取；其他插件和未发送的暂存项均不可访问。后续消息、重试和排队保留附件引用，附件不写入 localStorage。新会话、撤销权限、禁用、更新及卸载清理附件；停止或切换访问模式保留同一插件会话的引用。为控制内存，每会话最多 24 组 / 3 MB，达到后需新建会话。图片以 [Chat Completions 的 image_url 内容块](https://developers.openai.com/api/docs/guides/images-vision?api-mode=chat)发送，需要所配置服务/模型支持图片输入。

批准方式由宿主保存为每插件偏好，支持“逐次审阅”和“自动批准普通修改”。插件没有设置批准方式或自行确认的 RPC。用户选自动批准也不会增加清单外权限或越过选区范围，且 Chat 不提供修改工具。普通修改返回 `applied:true, awaiting_user_review:false`，含新的 `revision` / `length`；插件必须清除旧读取缓存。自动修改不会让当前 Agent 因自己的写入而中断，用户编辑、切换文档及撤销依旧使旧快照失效。风险资源始终停在宿主审阅。撤销插件权限、禁用、升级或卸载时重置自动批准偏好。

## 编辑器原生修改视图（1.7）

通用修改模型、位置跟踪、正文标记、原生对比面板和精确回退在 [编辑器修改核心](../changes/README.md) 实现，不由 AI 包拥有。AI 只持有记录 ID，使用 `changes` 界面节点将卡片锚定到本轮回复之后。已应用卡片支持“正文查看”和“撤销本次”；覆盖过的范围无法精确撤销时由核心拒绝，用户仍可使用编辑器历史。

SDK 新增 `sdk.changes.get(id)`、`list()`、`show(id, hunk?)`、`hide()`。它们要求 `document.read`，且仅允许当前插件代次和当前范围内的自有记录；没有 apply/approve/revert RPC。宿主原生界面可以查看历史记录，插件重启不会因此取得旧范围的读取能力。

批准菜单、连接区和修改卡片已移除常驻操作说明。资源授权仍保留具体地址、勾选项和应用按钮。

1.7.1 的消息节点可设置 `attachmentContext` 为已发送附件 token，由宿主绘制图片缩略图/文件卡片和点击预览；模型输出不能提供预览 URL。已发送图片卡片宽度最多 96px，图片高度 64px，保持比例，点击可放大查看。该引用随对话及队列保留。聊天 Markdown 兼容中文引号/标点紧邻双星号的粗体，代码与转义文本保留原样。

## AI Agent 1.8：搜索、文件与模型选择

在插件管理中将 Infinite Agent 更新至 **1.8.0** 并重新启用；此版本新增工作文件夹权限和搜索连接，因此旧安装不会静默扩大授权。

- **连接与设置** 按 AI 服务、Tavily 搜索、模型和 Agent 能力分区。支持密钥显示/隐藏、连接 JSON 粘贴和保存后的密钥保留。
- **获取全部模型** 使用表单当前的地址与密钥调用 `GET /models`，无需先保存。完整展示返回的模型 ID，支持搜索和选择，不再截取前 60 个；服务未实现模型列表时仍可手动填写模型 ID。修改连接后需要重新获取，旧请求不会覆盖新连接的列表。
- **联网搜索** 需要单独配置 Tavily 密钥，默认端点为 `https://api.tavily.com`。`web_search` 经宿主连接代理调用 `POST /search`，返回来源链接和摘要供模型引用。请求格式参照 [Tavily Search API](https://help.tavily.com/articles/4840311948-tavily-search-api)。可以在设置中关闭搜索。
- **当前选区** 会在每轮模型请求前读取；发送时还会把选中文字作为消息附件保存，便于检查、排队和重试。选区上下文最多 16000 UTF-16 单位，较长选区可继续使用文档读取工具。已添加 4 个附件时不再追加选区附件，当前选区仍会随本轮系统上下文发送。
- **文件操作** 在桌面版中使用资源管理器打开的工作文件夹，提供 `list_files`、`read_file`、`write_file`。支持现有目录中的文本文件新建与修改；单文件最多 256 KB，读取支持分段。Chat 只读；Agent 写入遵循输入区的逐次审阅/自动批准设置。文件写入通过原生确认窗预览，与当前文档的可撤销修改审阅分开，文件写入不进入编辑器撤销历史。
- 覆盖文件必须提供读取时返回的版本；提交前再次检查版本，避免覆盖其他程序的修改。路径禁止越出工作文件夹或访问符号链接、`.git`。当前打开的文件及 `.ipkg` 文档（包括兼容的 `.infdoc`/`.idoc`）通过文档或包内接口编辑。Web 版保留附件上传、搜索和文档编辑，但本地文件夹工具需要桌面版。

SDK `files.status/list/read/write` 均由宿主校验权限；工作文件夹标识和批准方式由宿主提供，插件无法通过参数绕过 Chat 只读或自行批准。SDK API 版本为 `1.8.0`。

## 1.9：IPKG workspace 与包外授权

文档包现在以 `.ipkg` 为默认格式，继续兼容 `.infdoc` / `.idoc`。包内文件通过通用 Rust `document::package` 接口访问，文件浏览器和公共 `sdk.package.status/list/read/write/delete` 使用同一文档状态，不依赖 AI 插件。SDK 权限为 `package.read` / `package.write`；仅有包写权限的插件也可声明可编辑模式。

正文、布局、清单、图片、字体及任意附件都出现在文件浏览器中。未知文件和空目录在保存时保留。包内附件的变更先暂存并标记文档未保存，随保存/自动保存提交；覆盖和删除使用读取时的版本检查。正文插件修改仍由 `document.propose` 处理；清单与必需入口文件受到完整性保护。包内附件变更不属于正文撤销历史。

批准菜单新增默认关闭的“自动批准包外文件操作”。普通文档/包内修改可随总自动批准开关自动应用；包外目录浏览、读取和写入只有在两个开关同时开启时自动批准，否则逐次授权。插件不能通过 SDK 自行改变这些开关，也不能传入 approval 绕过授权。Chat 始终禁止写入。撤销权限、停用或升级插件会重置批准偏好。
