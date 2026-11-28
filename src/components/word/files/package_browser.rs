use super::explorer::{Chevron, ExplorerIcon, FileIcon};
use super::package::PackageSession;
use crate::document::package::{file_version, list_files, read_file, PackageWorkspace};
use base64::Engine as _;
use dioxus::html::HasFileData;
use dioxus::prelude::*;
use std::collections::BTreeSet;

fn add_files(
    mut state: PackageSession,
    prefix: &str,
    files: Vec<(String, Vec<u8>)>,
) -> Result<(), String> {
    let mut document = state.document.peek().clone();
    let mut resources = state.resources.peek().clone();
    let paths = PackageWorkspace {
        document: &mut document,
        resources: &mut resources,
    }
    .import_files(prefix, files)?;
    state.document.set(document);
    state.resources.set(resources);
    state.status.set(format!(
        "已添加 {} 个文件；保存文档包后写入磁盘",
        paths.len()
    ));
    Ok(())
}

#[cfg(feature = "desktop")]
async fn read_native_files(
    paths: Vec<std::path::PathBuf>,
) -> Result<Vec<(String, Vec<u8>)>, String> {
    super::super::platform::background::run(move || {
        let mut files = Vec::new();
        let mut total = 0;
        for path in paths {
            let metadata = std::fs::symlink_metadata(&path)
                .map_err(|e| format!("无法读取 {}：{e}", path.display()))?;
            if !metadata.is_file() {
                return Err("请拖入文件；文件夹请使用新建文件夹".into());
            }
            total += metadata.len();
            if metadata.len() > 128 * 1024 * 1024 || total > 512 * 1024 * 1024 {
                return Err("添加的文件大小超过文档包限制".into());
            }
            let name = path
                .file_name()
                .ok_or("文件名无效")?
                .to_string_lossy()
                .into_owned();
            let bytes = std::fs::read(&path).map_err(|e| format!("读取 {name} 失败：{e}"))?;
            files.push((name, bytes));
        }
        Ok(files)
    })
    .await?
}

#[component]
fn PackageTree(
    files: ReadSignal<Vec<(String, usize)>>,
    prefix: String,
    selected_folder: Signal<String>,
    on_select: EventHandler<String>,
    on_drop: EventHandler<(String, DragEvent)>,
) -> Element {
    let mut folders = BTreeSet::new();
    let mut direct = Vec::new();
    for (path, size) in files.read().iter() {
        let Some(tail) = path.strip_prefix(&prefix) else {
            continue;
        };
        if let Some((folder, _)) = tail.split_once('/') {
            if !folder.is_empty() {
                folders.insert(folder.to_string());
            }
        } else if !tail.is_empty() {
            direct.push((path.clone(), tail.to_string(), *size));
        }
    }
    rsx! {
        for folder in folders {
            details { class: "explorer-package-directory", open: true, "data-package-folder": format!("{prefix}{folder}/"),
                ondrop: { let prefix = format!("{prefix}{folder}/"); move |event| { event.prevent_default(); event.stop_propagation(); on_drop.call((prefix.clone(), event)); } },
                summary {
                    class: if selected_folder() == format!("{prefix}{folder}/") { "selected" } else { "" },
                    onclick: { let path = format!("{prefix}{folder}/"); move |_| selected_folder.set(path.clone()) },
                    ExplorerIcon { kind: "folder" } "{folder}"
                }
                PackageTree { files, prefix: format!("{prefix}{folder}/"), selected_folder, on_select, on_drop }
            }
        }
        for (path, name, size) in direct {
            button { class: "explorer-row explorer-package-file", r#type: "button", title: "{path} · {size} 字节", "data-package-path": path.clone(),
                onclick: move |_| on_select.call(path.clone()),
                FileIcon { name } span { class: "explorer-label", "{path.rsplit('/').next().unwrap_or_default()}" } small { "{size} B" }
            }
        }
    }
}

#[component]
fn PackageFileEditor(path: String, on_close: EventHandler<()>) -> Element {
    let mut state = use_context::<PackageSession>();
    let original = use_signal(|| {
        read_file(&state.document.peek(), &state.resources.peek(), &path).unwrap_or_default()
    });
    let text_file = use_hook(|| std::str::from_utf8(&original.read()).is_ok());
    let mut draft = use_signal(|| {
        std::str::from_utf8(&original.read())
            .unwrap_or_default()
            .to_string()
    });
    let mut error = use_signal(|| None::<String>);
    let readonly = path == "manifest.toml" || !text_file;
    let apply_path = path.clone();
    rsx! {
        div { class: "explorer-package-preview-backdrop",
            section { class: "explorer-package-preview", role: "dialog", aria_modal: "true", aria_label: "包内文件编辑器",
                header { strong { "{path}" } button { r#type: "button", onclick: move |_| on_close.call(()), "关闭" } }
                p { if readonly { "此文件只读" } else { "编辑包内文件，应用后随文档包一起保存" } }
                if text_file {
                    textarea { class: "package-text-editor", aria_label: "包内文件内容", readonly, value: draft(), onmounted: move |event| async move { let _ = event.data().set_focus(true).await; }, oninput: move |event| draft.set(event.value()) }
                } else if let Some(mime) = crate::storage::resource_mime(std::path::Path::new(&path)).filter(|mime| matches!(*mime, "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif")) {
                    img { src: crate::storage::encode_data_url(mime, &original.read()), alt: path.clone() }
                } else { p { "二进制文件 · {original.read().len()} 字节" } }
                if let Some(error) = error() { p { class: "explorer-error", role: "alert", "{error}" } }
                if !readonly {
                    button { class: "explorer-open-folder", r#type: "button", onclick: move |_| {
                        let mut document = state.document.peek().clone();
                        let mut resources = state.resources.peek().clone();
                        let result = PackageWorkspace { document: &mut document, resources: &mut resources }
                            .write(&apply_path, draft().into_bytes(), Some(&file_version(&original.read())));
                        match result {
                            Ok(_) => {
                                state.document.set(document); state.resources.set(resources);
                                state.status.set(format!("已更新 {apply_path}；保存文档包后写入磁盘"));
                                on_close.call(());
                            }
                            Err(message) => error.set(Some(message)),
                        }
                    }, "应用修改" }
                }
            }
        }
    }
}

#[component]
pub(super) fn PackageBrowser(busy: bool) -> Element {
    let mut state = use_context::<PackageSession>();
    let mut open = use_signal(|| true);
    let mut selected = use_signal(|| None::<String>);
    let mut selected_folder = use_signal(String::new);
    let mut query = use_signal(String::new);
    let mut creating = use_signal(|| None::<bool>);
    let mut name = use_signal(String::new);
    let mut error = use_signal(|| None::<String>);
    let mut importing = use_signal(|| false);
    use_effect(move || {
        let _ = (state.revision)();
        selected.set(None);
        selected_folder.set(String::new());
        creating.set(None);
        error.set(None);
    });
    use_future(move || async move {
        let mut bridge = document::eval(include_str!("../../../../web/package_explorer.js"));
        while let Ok(message) = bridge.recv::<serde_json::Value>().await {
            if message["revision"].as_u64() != Some(*state.revision.peek()) {
                continue;
            }
            let revision = *state.revision.peek();
            let prefix = message["prefix"].as_str().unwrap_or_default().to_string();
            if let Some(message) = message["error"].as_str() {
                error.set(Some(message.into()));
                continue;
            }
            if *importing.peek() {
                continue;
            }
            importing.set(true);
            let result: Result<Vec<(String, Vec<u8>)>, String> = async {
                if let Some(files) = message["files"].as_array() {
                    return files
                        .iter()
                        .map(|file| {
                            let name = file["name"].as_str().ok_or("文件名无效")?.to_string();
                            let bytes = base64::engine::general_purpose::STANDARD
                                .decode(file["content"].as_str().ok_or("文件内容无效")?)
                                .map_err(|_| "文件编码无效")?;
                            Ok((name, bytes))
                        })
                        .collect();
                }
                #[cfg(feature = "desktop")]
                {
                    let paths = if let Some(uris) = message["uris"].as_str() {
                        crate::import::paths_from_dropped_file_urls(uris)?
                    } else {
                        message["paths"]
                            .as_array()
                            .ok_or("拖入的文件路径无效")?
                            .iter()
                            .map(|p| {
                                p.as_str()
                                    .map(std::path::PathBuf::from)
                                    .ok_or("文件路径无效".to_string())
                            })
                            .collect::<Result<Vec<_>, _>>()?
                    };
                    read_native_files(paths).await
                }
                #[cfg(not(feature = "desktop"))]
                Err("本地路径拖入适用于桌面版，请使用添加文件".into())
            }
            .await;
            importing.set(false);
            if revision != *state.revision.peek() {
                continue;
            }
            match result.and_then(|files| add_files(state, &prefix, files)) {
                Ok(()) => {
                    error.set(None);
                    open.set(true);
                }
                Err(message) => error.set(Some(message)),
            }
        }
    });
    use_drop(|| {
        let _ = document::eval("window.__infinitePackageExplorerAbort?.abort();");
    });
    let files = use_memo(move || {
        list_files(&state.document.read(), &state.resources.read(), "")
            .unwrap_or_default()
            .into_iter()
            .map(|file| (file.path, file.bytes))
            .collect::<Vec<_>>()
    });
    let filtered = use_memo(move || {
        let query = query().to_lowercase();
        files
            .read()
            .iter()
            .filter(|(path, _)| path.to_lowercase().contains(&query))
            .cloned()
            .collect::<Vec<_>>()
    });
    let mut create = move || {
        let Some(folder) = creating() else {
            return;
        };
        let relative = name().trim().trim_end_matches('/').to_string();
        if relative.is_empty() {
            error.set(Some("请输入文件或文件夹名称".into()));
            return;
        }
        let path = format!(
            "{}{relative}{}",
            selected_folder(),
            if folder { "/" } else { "" }
        );
        let mut document = state.document.peek().clone();
        let mut resources = state.resources.peek().clone();
        let result = PackageWorkspace {
            document: &mut document,
            resources: &mut resources,
        }
        .write(&path, vec![], None);
        match result {
            Ok(_) => {
                state.document.set(document);
                state.resources.set(resources);
                state
                    .status
                    .set(format!("已新建 {path}；保存文档包后写入磁盘"));
                creating.set(None);
                name.set(String::new());
                query.set(String::new());
                error.set(None);
                if folder {
                    selected_folder.set(path);
                } else {
                    selected.set(Some(path));
                }
            }
            Err(message) => error.set(Some(message)),
        }
    };
    let on_drop = use_callback(move |(prefix, event): (String, DragEvent)| {
        event.prevent_default();
        event.stop_propagation();
        if busy || importing() {
            return;
        }
        let files = event.data().files();
        if files.is_empty() {
            return;
        }
        let revision = *state.revision.peek();
        importing.set(true);
        spawn(async move {
            let mut added = Vec::new();
            let mut total = 0;
            let result = async {
                for file in files {
                    total += file.size();
                    if file.size() > 128 * 1024 * 1024 || total > 512 * 1024 * 1024 {
                        return Err("添加的文件大小超过文档包限制".to_string());
                    }
                    let bytes = file.read_bytes().await.map_err(|e| e.to_string())?;
                    added.push((file.name(), bytes.to_vec()));
                }
                Ok(added)
            }
            .await;
            importing.set(false);
            if revision != *state.revision.peek() {
                return;
            }
            if let Err(message) = result.and_then(|files| add_files(state, &prefix, files)) {
                error.set(Some(message));
            }
        });
    });
    rsx! {
        section { id: "package-browser", class: "explorer-package", aria_label: "当前文档包的全部文件",
            "data-expanded": open(),
            "data-revision": (state.revision)(), "data-selected-folder": selected_folder(),
            ondragover: move |event| { event.prevent_default(); event.stop_propagation(); },
            "data-busy": busy || importing(),
            ondrop: move |event| on_drop.call((String::new(), event)),
            div { class: "explorer-package-heading",
                button { class: "explorer-section-heading", r#type: "button", aria_expanded: open(), onclick: move |_| open.set(!open()),
                    Chevron { open: open() } "文档包内容" span { class: "explorer-section-count", "{files.read().iter().filter(|(path, _)| !path.ends_with('/')).count()}" }
                }
                div { class: "explorer-actions",
                    for (folder, label, icon) in [(false, "新建文件", "new-file"), (true, "新建文件夹", "new-folder")] {
                        button { class: "explorer-action", r#type: "button", title: label, aria_label: label, disabled: busy || importing(), onclick: move |_| { creating.set(Some(folder)); name.set(String::new()); error.set(None); open.set(true); }, ExplorerIcon { kind: icon } }
                    }
                    button { class: "explorer-action", r#type: "button", title: "添加文件", aria_label: "添加文件", disabled: busy || importing(), onclick: move |_| { let _ = document::eval("document.getElementById('package-add-files')?.click();"); }, ExplorerIcon { kind: "add" } }
                    input { id: "package-add-files", r#type: "file", multiple: true, hidden: true }
                }
            }
            if open() {
                div { class: "explorer-package-body",
                    button { class: "package-root-row", r#type: "button", "data-package-folder": "", onclick: move |_| selected_folder.set(String::new()),
                        title: "点击选择包根目录，拖入文件添加到根目录", ExplorerIcon { kind: "folder-open" } "根目录"
                    }
                    if !selected_folder().is_empty() { p { class: "package-target-folder", "添加到：{selected_folder}" } }
                    if let Some(folder) = creating() {
                        div { class: "package-create-row",
                            input { aria_label: if folder { "新文件夹名称" } else { "新文件名称" }, placeholder: if folder { "文件夹名称" } else { "文件名，例如 notes.md" }, value: name(), onmounted: move |event| async move { let _ = event.data().set_focus(true).await; }, oninput: move |event| name.set(event.value()),
                                onkeydown: move |event| { if event.key() == Key::Enter { create(); } else if event.key() == Key::Escape { creating.set(None); } }
                            }
                            button { r#type: "button", onclick: move |_| create(), "创建" }
                            button { r#type: "button", aria_label: "取消新建", onclick: move |_| { creating.set(None); error.set(None); }, "取消" }
                        }
                    }
                    div { class: "explorer-filter", ExplorerIcon { kind: "search", size: 13 }
                        input { r#type: "search", placeholder: "筛选包内文件…", aria_label: "筛选包内全部文件", value: query(), oninput: move |event| query.set(event.value()) }
                    }
                    div { class: "explorer-tree explorer-package-tree", "data-package-folder": "",
                        PackageTree { files: filtered, prefix: String::new(), selected_folder, on_drop, on_select: move |path| {
                            if state.document.peek().package.as_ref().is_some_and(|package| path == package.document) {
                                let _ = document::eval("(document.querySelector('.ProseMirror') ?? document.querySelector('.cm-content'))?.focus();");
                            } else { selected.set(Some(path)); }
                        } }
                        if filtered.read().is_empty() { p { class: "explorer-empty", "没有匹配的包内文件" } }
                    }
                    p { class: "package-drop-hint", if importing() { "正在添加文件…" } else { "拖入文件添加到包内，也可从下方工作文件夹拖入" } }
                }
            }
            if let Some(error) = error() { p { class: "explorer-error", role: "alert", "{error}" } }
        }
        if let Some(path) = selected() { PackageFileEditor { key: "{path}", path, on_close: move |_| selected.set(None) } }
    }
}
