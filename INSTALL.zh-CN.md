# 编译与本机安装指南

本指南适用于 Arch Linux x86_64，将当前工作区的 Infinite Editor 桌面版编译后安装到当前用户目录。构建包含尚未提交的源码修改；不需要先提交或拉取代码。

## 1. 准备环境

在项目根目录打开终端。当前电脑的项目路径是：

```bash
cd /home/hacktor/Programming/rust/dioxus/infinite-editor
```

检查工具链：

```bash
rustc --version
cargo --version
dx --version
node --version
npm --version
```

编写本指南时，本机已有 Rust、Cargo、Dioxus CLI 0.7.3、Node/npm、GTK 3 和 WebKitGTK 4.1，无需重复安装。当前 `Cargo.lock` 锁定 Dioxus 0.7.3，建议保持 CLI 为相同版本。

如果在新环境准备依赖，可执行：

```bash
sudo pacman -Syu --needed \
  base-devel pkgconf gtk3 webkit2gtk-4.1 openssl \
  librsvg xdotool curl wget file \
  appmenu-gtk-module libappindicator-gtk3
```

新环境还需要 Rust 工具链和 Node/npm；可通过 [Rust 官方安装说明](https://www.rust-lang.org/tools/install)准备 Rust，并安装 Arch 的 `nodejs`、`npm` 软件包。已有 Node LTS 环境可以继续使用。

缺少 Dioxus CLI 时，使用 Cargo 安装指定版本：

```bash
cargo install dioxus-cli --version 0.7.3 --locked
```

确保 `~/.cargo/bin` 位于 `PATH` 中。Linux 桌面依赖可对照 [Dioxus 0.7 官方安装文档](https://dioxuslabs.com/learn/0.7/getting_started/)。本指南的桌面构建不需要安装 WebAssembly target。

## 2. 生成编辑器和插件资源

在项目根目录执行：

```bash
npm ci
npm --prefix plugins/references ci
npm run build
```

`npm ci` 根据 `package-lock.json` 安装 JavaScript 依赖；`npm run build` 生成源码编辑器、所见即所得编辑器、文档渲染、公式和插件资源。

安装当前源码时应完整生成这些资源，确保 `web/` 和 `plugins/` 中的最新修改进入桌面程序。生成操作可能更新 `assets/` 中的文件。

## 3. 编译正式桌面版

```bash
dx build --linux --release --locked
```

`--release` 启用正式构建优化，`--locked` 要求保持现有 `Cargo.lock`。首次编译会下载 Rust 依赖，耗时取决于网络和电脑性能。

如修改依赖后遇到 lockfile 必须更新的错误，应先确认依赖变更并更新 `Cargo.lock`，再重试。不要将旧的编译产物当成本次构建结果。

构建成功后，完整应用目录为：

```text
target/dx/infinite-editor/release/linux/app/
├── infinite-editor
└── assets/
```

必须保留整个 `app/` 目录，包括 `assets/`。本项目使用 Dioxus 管理运行资源，安装时请使用 `dx build` 的应用目录。

## 4. 试运行

在图形桌面的终端执行：

```bash
./target/dx/infinite-editor/release/linux/app/infinite-editor
```

可以打开项目中的 `examples/test-document.ipkg`，检查编辑、另存为和插件界面。验证完成后关闭程序，再执行安装，避免覆盖正在运行的文件。

## 5. 安装到当前用户目录

以下操作无需 `sudo`，仍在项目根目录执行。每条命令成功后再执行下一条：

```bash
mkdir -p "$HOME/.local/opt/infinite-editor" "$HOME/.local/bin"

cp -a target/dx/infinite-editor/release/linux/app/. \
  "$HOME/.local/opt/infinite-editor/"

ln -sfn "$HOME/.local/opt/infinite-editor/infinite-editor" \
  "$HOME/.local/bin/infinite-editor"

bash scripts/install-desktop-entry.sh \
  "$HOME/.local/opt/infinite-editor/infinite-editor"
```

安装后的用途和位置：

| 内容 | 默认位置 |
| --- | --- |
| 程序和运行资源 | `~/.local/opt/infinite-editor/` |
| 终端启动链接 | `~/.local/bin/infinite-editor` |
| 应用菜单入口 | `~/.local/share/applications/infinite-editor.desktop` |
| 应用图标 | `~/.local/share/icons/hicolor/256x256/apps/infinite-editor.png` |
| `.ipkg` MIME 定义 | `~/.local/share/mime/packages/infinite-editor.xml` |

如果设置了 `XDG_DATA_HOME`，菜单、图标和 MIME 定义会安装到该目录下的对应位置。

现在可以在桌面应用菜单搜索 **Infinite Editor**，也可以在文件管理器的“打开方式”中选择它。注册脚本不会改变现有文档类型的默认打开程序。

终端直接启动：

```bash
"$HOME/.local/bin/infinite-editor"
```

若希望直接输入 `infinite-editor`，确保 `~/.local/bin` 位于 `PATH`。当前终端可以执行：

```bash
export PATH="$HOME/.local/bin:$PATH"
infinite-editor
```

若需永久生效，将上面的 `export` 行加入所用 shell 的配置文件，例如 Bash 的 `~/.bashrc` 或 Zsh 的 `~/.zshrc`。

程序已复制到固定安装目录，之后清理项目的 `target/` 不影响已安装的副本。移动安装目录后，应重新创建启动链接并运行菜单注册脚本。

## 6. 导出功能和设置文件

PDF、PNG、JPEG 和长图导出需要系统安装 Chromium、Google Chrome 或 Microsoft Edge；DOCX/ODT 导出还需要 Pandoc。

在 Arch Linux 上可安装：

```bash
sudo pacman -Syu --needed chromium pandoc-cli
```

编写本指南时，本机已有 Chromium 和 Pandoc。可检查命令是否可用：

```bash
chromium --version
pandoc --version
```

默认用户设置文件为：

```text
~/.config/infinite-editor/settings.toml
```

如果设置了 `XDG_CONFIG_HOME`，则使用 `$XDG_CONFIG_HOME/infinite-editor/settings.toml`。设置文件在首次启动时创建，格式参考 [settings.example.toml](settings.example.toml)。手动修改后重启程序。

## 7. 后续更新

更新源码后，先退出已安装的 Infinite Editor，再在项目根目录执行：

```bash
npm ci
npm --prefix plugins/references ci
npm run build
dx build --linux --release --locked
```

以上命令全部成功后，重复第 5 节的安装命令，即可更新程序、运行资源和菜单入口。用户设置保存在独立的配置目录中。

## 常见问题

### 下载依赖时连接 `127.0.0.1:7897` 失败

项目的 [.cargo/config.toml](.cargo/config.toml) 配置了：

```toml
[http]
proxy = "http://127.0.0.1:7897"
```

如果使用该代理，请先启动代理服务。需要临时直连时，可覆盖本次 Rust 构建的代理配置：

```bash
CARGO_HTTP_PROXY= dx build --linux --release --locked
```

该覆盖只作用于这条命令，不会修改项目配置，也不会改变 npm 的代理配置。

### 提示找不到 GTK 或 WebKitGTK

确认安装了 `gtk3`、`webkit2gtk-4.1` 和 `pkgconf`，并检查：

```bash
pkg-config --modversion gtk+-3.0 webkit2gtk-4.1 javascriptcoregtk-4.1
```

应输出三个版本号。WebKitGTK 4.0 不能替代本项目需要的 4.1。

### 更新后界面仍是旧版本

确认 `npm run build` 和 `dx build --linux --release --locked` 都成功，然后重新复制完整 `app/` 目录，并退出旧进程后重新启动。

### 菜单中找不到应用

确认菜单注册脚本成功，且安装目录中的 `infinite-editor` 可执行。可以先通过上面的绝对路径命令启动；桌面菜单未刷新时，注销并重新登录后再检查。

### 只需要开发调试

完成资源构建后，在项目根目录运行：

```bash
dx serve --linux
```

这会启动开发模式；本机长期使用的安装版按前面的 release 构建和安装步骤生成。
