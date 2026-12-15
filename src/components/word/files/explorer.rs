use crate::engine::EditorMode;
use dioxus::prelude::*;
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum SidebarPanel {
    Files,
    Outline,
    Extensions,
    Plugin,
}

impl SidebarPanel {
    fn name(panel: Option<Self>) -> &'static str {
        match panel {
            Some(Self::Files) => "files",
            Some(Self::Outline) => "outline",
            Some(Self::Extensions) => "extensions",
            Some(Self::Plugin) => "plugin",
            None => "closed",
        }
    }
}

/// Owned by the workspace so switching to the File tab preserves navigation.
#[derive(Clone, Copy, PartialEq)]
pub(crate) struct ExplorerState {
    pub(crate) panel: Signal<Option<SidebarPanel>>,
    pub(crate) root: Signal<Option<PathBuf>>,
    expanded: Signal<BTreeSet<PathBuf>>,
    pub(crate) refresh: Signal<u64>,
    query: Signal<String>,
    picking: Signal<bool>,
    error: Signal<Option<String>>,
    folder_open: Signal<bool>,
}

pub(crate) fn use_explorer() -> ExplorerState {
    ExplorerState {
        panel: use_signal(|| Some(SidebarPanel::Outline)),
        root: use_signal(|| None),
        expanded: use_signal(BTreeSet::new),
        refresh: use_signal(|| 0),
        query: use_signal(String::new),
        picking: use_signal(|| false),
        error: use_signal(|| None),
        folder_open: use_signal(|| true),
    }
}

fn toggle_directory(mut state: ExplorerState, path: PathBuf) {
    state.expanded.with_mut(|expanded| {
        if !expanded.remove(&path) {
            expanded.insert(path);
        }
    });
}

pub(crate) fn choose_folder(mut state: ExplorerState) {
    #[cfg(feature = "desktop")]
    {
        if (state.picking)() {
            return;
        }
        state.picking.set(true);
        spawn(async move {
            let folder = rfd::AsyncFileDialog::new()
                .set_title("打开工作文件夹")
                .pick_folder()
                .await;
            state.picking.set(false);
            if let Some(folder) = folder {
                let path = folder.path().to_path_buf();
                state.expanded.set(BTreeSet::from([path.clone()]));
                state.root.set(Some(path));
                state.folder_open.set(true);
                state.query.set(String::new());
                state.error.set(None);
                state
                    .refresh
                    .with_mut(|value| *value = value.wrapping_add(1));
            }
        });
    }
    #[cfg(not(feature = "desktop"))]
    state.error.set(Some("请在桌面版中打开本地文件夹。".into()));
}

#[derive(Clone, PartialEq, Debug)]
struct FileEntry {
    path: PathBuf,
    name: String,
    directory: bool,
    supported: bool,
}

#[cfg(feature = "desktop")]
fn read_directory(path: &std::path::Path) -> Result<Vec<FileEntry>, String> {
    let entries = std::fs::read_dir(path).map_err(|error| format!("无法读取文件夹：{error}"))?;
    let mut result = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|error| format!("无法读取目录项：{error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("无法读取文件类型：{error}"))?;
        // Do not follow directory symlinks: a workspace can contain cycles or
        // links outside the folder the user selected.
        let directory = file_type.is_dir();
        let path = entry.path();
        let supported =
            file_type.is_file() && crate::import::classify_startup_path(path.clone()).is_ok();
        result.push(FileEntry {
            name: entry.file_name().to_string_lossy().into_owned(),
            path,
            directory,
            supported,
        });
    }
    result.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok(result)
}

#[component]
pub(super) fn ExplorerIcon(kind: &'static str, #[props(default = 16)] size: u16) -> Element {
    let path = match kind {
        "new-file" => "M5 3h9l5 5v6 M14 3v6h5 M5 3v18h7 M18 15v8 M14 19h8",
        "new-folder" => "M3 7V5h6l2 2h10v7 M3 7v13h9 M18 15v8 M14 19h8",
        "add" => "M12 5v14 M5 12h14",
        "files" => "M8 3h9l4 4v14H8z M17 3v5h4 M4 7H3v14h1",
        "outline" => "M8 5h13 M8 12h13 M8 19h13 M3 5h.01 M3 12h.01 M3 19h.01",
        "extensions" => "M3 3h7v7H3z M3 14h7v7H3z M14 14h7v7h-7z M17 2l5 5-5 5-5-5z",
        "folder" => "M3 7V5h6l2 2h10v13H3z",
        "folder-open" => "M3 10V5h6l2 2h10v3 M3 10h19l-3 10H3z",
        "refresh" => "M20 7v5h-5 M4 17v-5h5 M6 7a7 7 0 0 1 12-1l2 3 M4 15l2 3a7 7 0 0 0 12-1",
        "collapse" => "M8 3h13v13 M3 8h13v13H3z M6 14h7",
        "close" => "m6 6 12 12 M6 18 18 6",
        "search" => "M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0",
        "markdown" => "M3 5h18v14H3z M6 15V9l3 3 3-3v6 M17 9v6l-2-2 M17 15l2-2",
        "document" => "M5 3h9l5 5v13H5z M14 3v6h5 M8 13h8 M8 17h6",
        _ => "M5 3h9l5 5v13H5z M14 3v6h5",
    };
    rsx! {
        svg { width: size, height: size, view_box: "0 0 24 24", fill: "none",
            stroke: "currentColor", stroke_width: "1.5", stroke_linecap: "round",
            stroke_linejoin: "round", "aria-hidden": "true",
            path { d: path }
        }
    }
}

#[component]
pub(super) fn Chevron(open: bool) -> Element {
    rsx! {
        svg { class: if open { "explorer-chevron expanded" } else { "explorer-chevron" },
            width: "12", height: "12", view_box: "0 0 16 16", fill: "none",
            stroke: "currentColor", stroke_width: "1.5", "aria-hidden": "true",
            path { d: "m6 3 5 5-5 5" }
        }
    }
}

#[component]
fn DirectoryEntries(
    path: ReadSignal<PathBuf>,
    state: ExplorerState,
    current_file: Option<PathBuf>,
    busy: bool,
    depth: usize,
    on_open: EventHandler<PathBuf>,
) -> Element {
    let entries = use_resource(move || {
        let path = path();
        let _ = (state.refresh)();
        async move {
            #[cfg(feature = "desktop")]
            {
                super::super::platform::background::run(move || read_directory(&path))
                    .await
                    .and_then(|result| result)
            }
            #[cfg(not(feature = "desktop"))]
            {
                let _ = path;
                Err::<Vec<FileEntry>, _>("请在桌面版中浏览本地文件夹".to_string())
            }
        }
    });
    let query = (state.query)().trim().to_lowercase();
    let entries = entries.read();
    rsx! {
        match entries.as_ref() {
            None => rsx! { div { class: "explorer-tree-message", role: "status", "正在读取…" } },
            Some(Err(error)) => rsx! { div { class: "explorer-tree-message error", role: "alert", "{error}" } },
            Some(Ok(entries)) => rsx! {
                if entries.is_empty() {
                    div { class: "explorer-tree-message", "空文件夹" }
                } else if !entries.iter().any(|entry| entry.directory || entry.name.to_lowercase().contains(&query)) {
                    div { class: "explorer-tree-message", "没有匹配的文件" }
                }
                for entry in entries.iter().filter(|entry| entry.directory || entry.name.to_lowercase().contains(&query)) {
                    ExplorerEntry {
                        key: "{entry.path.display()}", entry: entry.clone(), state,
                        current_file: current_file.clone(), busy, depth, on_open,
                    }
                }
            },
        }
    }
}

#[component]
fn ExplorerEntry(
    entry: FileEntry,
    state: ExplorerState,
    current_file: Option<PathBuf>,
    busy: bool,
    depth: usize,
    on_open: EventHandler<PathBuf>,
) -> Element {
    let path = entry.path.clone();
    let indentation = format!("--file-depth: {depth}");
    if entry.directory {
        let expanded = state.expanded.read().contains(&entry.path);
        let icon = if expanded { "folder-open" } else { "folder" };
        rsx! {
            div { class: "explorer-directory",
                button {
                    class: "explorer-row", r#type: "button", style: indentation,
                    title: entry.path.display().to_string(), aria_expanded: expanded,
                    onclick: move |_| toggle_directory(state, path.clone()),
                    Chevron { open: expanded }
                    span { class: "explorer-file-icon folder", ExplorerIcon { kind: icon } }
                    span { class: "explorer-label", "{entry.name}" }
                }
                if expanded {
                    div { class: "explorer-children",
                        DirectoryEntries { path: entry.path.clone(), state, current_file, busy, depth: depth + 1, on_open }
                    }
                }
            }
        }
    } else {
        let selected = current_file.as_ref() == Some(&entry.path);
        let tooltip = if entry.supported {
            entry.path.display().to_string()
        } else {
            format!(
                "{}（暂不支持直接打开，可拖入文档包添加）",
                entry.path.display()
            )
        };
        rsx! {
            button {
                class: if selected { "explorer-row selected" } else { "explorer-row" },
                r#type: "button", style: indentation, title: tooltip,
                aria_current: if selected { "page" } else { "false" },
                draggable: "true", "data-workspace-path": entry.path.display().to_string(),
                aria_disabled: busy || !entry.supported,
                onclick: move |_| { if !busy && entry.supported { on_open.call(path.clone()); } },
                span { class: "explorer-chevron-spacer" }
                FileIcon { name: entry.name.clone() }
                span { class: "explorer-label", "{entry.name}" }
            }
        }
    }
}

#[component]
pub(super) fn FileIcon(name: String) -> Element {
    let extension = name
        .rsplit('.')
        .next()
        .unwrap_or_default()
        .to_ascii_lowercase();
    let (kind, color) = match extension.as_str() {
        "md" | "markdown" | "mdown" | "mkd" => ("markdown", "markdown"),
        "ipkg" | "infdoc" | "idoc" => ("document", "native"),
        "doc" | "docx" | "odt" | "rtf" => ("document", "office"),
        "pdf" => ("document", "pdf"),
        _ => ("file", "plain"),
    };
    rsx! { span { class: "explorer-file-icon {color}", ExplorerIcon { kind } } }
}

#[component]
pub(crate) fn FileExplorer(
    mut state: ExplorerState,
    source: ReadSignal<Arc<str>>,
    editor_mode: EditorMode,
    current_file: Option<PathBuf>,
    busy: bool,
    has_package: bool,
    on_open: EventHandler<PathBuf>,
    #[props(default = false)] hidden: bool,
) -> Element {
    use_effect(|| {
        let _ = document::eval(include_str!("../../../../web/explorer_layout.js"));
    });
    use_future(move || async move {
        let mut bridge = document::eval(include_str!("../../../../web/plugins/sidebar_bridge.js"));
        while let Ok(view) = bridge.recv::<String>().await {
            state.panel.set(match view.as_str() {
                "extensions" => Some(SidebarPanel::Extensions),
                "plugin" => Some(SidebarPanel::Plugin),
                "files" => Some(SidebarPanel::Files),
                "outline" => Some(SidebarPanel::Outline),
                "closed" => None,
                _ => continue,
            });
        }
    });
    use_effect(move || {
        let name = SidebarPanel::name((state.panel)());
        let _ = document::eval(&format!("window.InfiniteSidebar?.sync('{name}');"));
    });
    use_drop(|| {
        let _ = document::eval(
            "delete window.InfiniteSidebar; window.__infiniteExplorerLayoutAbort?.abort();",
        );
    });
    let panel = (state.panel)();
    let root = (state.root)();
    rsx! {
        aside { class: "file-sidebar", aria_label: "工作区导航", hidden,
            "data-panel": SidebarPanel::name(panel),
            nav { class: "explorer-activity-bar", aria_label: "侧栏视图",
                for (kind, label, icon) in [(SidebarPanel::Files, "资源管理器", "files"), (SidebarPanel::Outline, "文档大纲", "outline")] {
                    button { class: if panel == Some(kind) { "explorer-activity active" } else { "explorer-activity" },
                        r#type: "button", title: label, aria_label: label, aria_pressed: panel == Some(kind),
                        aria_controls: "workspace-sidebar-panel",
                        onclick: move |_| state.panel.set(if (state.panel)() == Some(kind) { None } else { Some(kind) }),
                        ExplorerIcon { kind: icon, size: 23 }
                    }
                }
                button { id: "open-plugins", class: if panel == Some(SidebarPanel::Extensions) { "explorer-activity active" } else { "explorer-activity" },
                    r#type: "button", title: "插件管理", aria_label: "插件管理", aria_pressed: panel == Some(SidebarPanel::Extensions), aria_controls: "plugin-panel",
                    onclick: move |_| state.panel.set(if (state.panel)() == Some(SidebarPanel::Extensions) { None } else { Some(SidebarPanel::Extensions) }),
                    ExplorerIcon { kind: "extensions", size: 23 }
                }
                div { id: "plugin-contributions", class: "plugin-activity-contributions" }
            }
            if let Some(panel @ (SidebarPanel::Files | SidebarPanel::Outline)) = panel {
                section { class: "explorer-panel", id: "workspace-sidebar-panel", aria_label: if panel == SidebarPanel::Files { "资源管理器" } else { "文档大纲" },
                    header { class: "explorer-header",
                        span { class: "explorer-heading", if panel == SidebarPanel::Files { "资源管理器" } else { "文档大纲" } }
                        div { class: "explorer-actions",
                            if panel == SidebarPanel::Files {
                                button { class: "explorer-action", r#type: "button", title: "打开文件夹", aria_label: "打开文件夹", disabled: (state.picking)(), onclick: move |_| choose_folder(state), ExplorerIcon { kind: "folder-open" } }
                                button { class: "explorer-action", r#type: "button", title: "刷新资源管理器", aria_label: "刷新资源管理器", disabled: root.is_none(), onclick: move |_| state.refresh.with_mut(|value| *value = value.wrapping_add(1)), ExplorerIcon { kind: "refresh" } }
                                button { class: "explorer-action", r#type: "button", title: "折叠所有文件夹", aria_label: "折叠所有文件夹", disabled: root.is_none(), onclick: move |_| state.expanded.set(state.root.peek().clone().into_iter().collect()), ExplorerIcon { kind: "collapse" } }
                            }
                            button { class: "explorer-action", r#type: "button", title: "隐藏侧栏", aria_label: "隐藏侧栏", onclick: move |_| state.panel.set(None), ExplorerIcon { kind: "close", size: 14 } }
                        }
                    }
                    div { class: if panel == SidebarPanel::Files { "explorer-files" } else { "explorer-files explorer-hidden" }, "data-folder-open": (state.folder_open)(), "data-has-package": has_package,
                        if has_package {
                            super::package_browser::PackageBrowser { busy }
                            div { id: "explorer-pane-resize", class: "explorer-pane-resize", role: "separator", tabindex: "0",
                                aria_label: "调整文档包与工作文件夹的高度", aria_orientation: "horizontal",
                                aria_valuemin: "0", aria_valuemax: "100", aria_valuenow: "60",
                            }
                        }
                        section { class: "explorer-workspace", aria_label: "工作文件夹",
                            button { id: "explorer-folder-toggle", class: "explorer-section-heading explorer-root", r#type: "button",
                                title: root.as_ref().map(|path| path.display().to_string()).unwrap_or_else(|| "尚未打开文件夹".into()),
                                aria_expanded: (state.folder_open)(), aria_controls: "explorer-folder-content",
                                onclick: move |_| state.folder_open.set(!(state.folder_open)()),
                                Chevron { open: (state.folder_open)() }
                                span { class: "explorer-label", if let Some(root) = root.as_ref() { "{root.file_name().unwrap_or(root.as_os_str()).to_string_lossy()}" } else { "尚未打开文件夹" } }
                            }
                            if (state.folder_open)() {
                                div { id: "explorer-folder-content", class: "explorer-workspace-body",
                                    if let Some(root) = root.clone() {
                                        div { class: "explorer-filter",
                                            ExplorerIcon { kind: "search", size: 13 }
                                            input { r#type: "search", placeholder: "筛选文件…", aria_label: "筛选已展开目录中的文件", title: "按文件名筛选已展开的目录；展开文件夹可继续查找", value: (state.query)(), oninput: move |event| state.query.set(event.value()) }
                                        }
                                        div { class: "explorer-tree", aria_label: "文件和文件夹",
                                            DirectoryEntries { key: "{root.display()}", path: root.clone(), state, current_file: current_file.clone(), busy, depth: 0, on_open }
                                        }
                                    } else {
                                        div { class: "explorer-empty",
                                            span { class: "explorer-empty-icon", ExplorerIcon { kind: "folder-open", size: 28 } }
                                            p { "打开一个文件夹，浏览并编辑其中的文档。" }
                                            button { class: "explorer-open-folder", r#type: "button", disabled: (state.picking)() || !cfg!(feature = "desktop"), onclick: move |_| choose_folder(state), if (state.picking)() { "正在选择…" } else { "打开文件夹" } }
                                            if !cfg!(feature = "desktop") { p { class: "explorer-platform-hint", "本地文件夹浏览适用于桌面版" } }
                                            p { class: "explorer-supported", "Markdown · Infinite 文档 · Office · PDF" }
                                        }
                                    }
                                    if let Some(error) = (state.error)() { p { class: "explorer-error", role: "alert", "{error}" } }
                                }
                            }
                        }
                    }
                    div { class: if panel == SidebarPanel::Outline { "explorer-outline" } else { "explorer-outline explorer-hidden" },
                        super::outline::Outline { source, editor_mode }
                    }
                }
            }
            super::super::plugins::PluginHost { explorer: state, current_file: current_file.clone(), visible: matches!(panel, Some(SidebarPanel::Extensions | SidebarPanel::Plugin)) }
            div { id: "workspace-sidebar-resize", class: "workspace-sidebar-resize", role: "separator", tabindex: "0",
                aria_label: "调整侧栏宽度", aria_orientation: "vertical", aria_valuemin: "280", aria_valuemax: "640"
            }
        }
    }
}

#[cfg(all(test, feature = "desktop"))]
mod tests {
    use super::*;

    #[test]
    fn directory_listing_sorts_folders_first_and_classifies_documents() {
        let directory =
            std::env::temp_dir().join(format!("infinite-explorer-{}", std::process::id()));
        std::fs::create_dir_all(directory.join("z-folder")).unwrap();
        std::fs::write(directory.join("B.md"), "# Hello").unwrap();
        std::fs::write(directory.join("a.pdf"), "").unwrap();
        std::fs::write(directory.join("c.png"), "").unwrap();
        let entries = read_directory(&directory).unwrap();
        assert_eq!(
            entries
                .iter()
                .map(|entry| entry.name.as_str())
                .collect::<Vec<_>>(),
            ["z-folder", "a.pdf", "B.md", "c.png"]
        );
        assert!(entries[0].directory);
        assert!(entries[1].supported && entries[2].supported);
        assert!(!entries[3].supported);
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&directory, directory.join("loop")).unwrap();
            let entries = read_directory(&directory).unwrap();
            let link = entries.iter().find(|entry| entry.name == "loop").unwrap();
            assert!(!link.directory && !link.supported);
        }
        std::fs::remove_dir_all(directory).unwrap();
        assert!(read_directory(std::path::Path::new("/nonexistent/infinite-explorer")).is_err());
    }
}
