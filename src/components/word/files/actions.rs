use super::super::chrome::RibbonTab;
use super::backstage::{ExportTarget, SaveAsTarget};
use crate::document::{ProjectDocument, ResourceBundle};
#[cfg(feature = "desktop")]
use crate::storage;
use crate::storage::DocumentLocation;
use dioxus::prelude::*;
use std::path::Path;
#[cfg(feature = "desktop")]
use std::path::PathBuf;

pub(crate) fn file_name_or(path: &Path, fallback: &str) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback)
        .to_string()
}

/// The window title, save picker and exports all use the same file name.
pub(crate) fn document_file_name(
    document: &ProjectDocument,
    location: Option<&DocumentLocation>,
) -> String {
    location
        .map(|location| file_name_or(location.path(), "未命名文档.ipkg"))
        .unwrap_or_else(|| {
            let extension = if document.package.is_some() {
                "ipkg"
            } else {
                "md"
            };
            let title = document.layout.document.title.trim();
            let fallback = format!("未命名文档.{extension}");
            if title.is_empty() {
                return fallback;
            }
            let name = if title
                .to_ascii_lowercase()
                .ends_with(&format!(".{extension}"))
            {
                title.to_string()
            } else {
                format!("{title}.{extension}")
            };
            normalize_file_name(&name, extension).unwrap_or(fallback)
        })
}

pub(crate) fn normalize_file_name(name: &str, extension: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty()
        || name == "."
        || name == ".."
        || name.ends_with('.')
        || name
            .chars()
            .any(|ch| ch.is_control() || "<>:\"/\\|?*".contains(ch))
    {
        return Err("请输入有效文件名，不能包含路径或特殊字符".into());
    }
    let path = Path::new(name);
    match path.extension().and_then(|value| value.to_str()) {
        Some(value) if value.eq_ignore_ascii_case(extension) => Ok(name.into()),
        Some(_) => Err(format!("请保留 .{extension} 扩展名；转换格式请使用另存为")),
        None => Ok(format!("{name}.{extension}")),
    }
}

#[allow(unused_mut)] // These signals are mutated only by the native rename path.
pub(crate) fn rename_document(
    name: String,
    mut document: Signal<ProjectDocument>,
    mut saved_document: Signal<ProjectDocument>,
    mut location: Signal<Option<DocumentLocation>>,
    mut status: Signal<String>,
) {
    let current = location.peek().clone();
    let default_extension = if document.peek().package.is_some() {
        "ipkg"
    } else {
        "md"
    };
    let extension = current
        .as_ref()
        .and_then(|l| l.path().extension())
        .and_then(|s| s.to_str())
        .unwrap_or(default_extension);
    let name = match normalize_file_name(&name, extension) {
        Ok(name) => name,
        Err(error) => {
            status.set(error);
            return;
        }
    };
    if let Some(current) = current {
        #[cfg(feature = "desktop")]
        match storage::rename_document(&current, &name) {
            Ok(next) => {
                // Loose resources keep their existing relative root when the Markdown file moves.
                if matches!(current, DocumentLocation::Loose { .. }) {
                    let root = storage::default_assets_path(current.path())
                        .file_name()
                        .unwrap_or_default()
                        .to_string_lossy()
                        .into_owned();
                    if document.peek().layout.resources.root.is_empty() {
                        document.write().layout.resources.root = root.clone();
                    }
                    if saved_document.peek().layout.resources.root.is_empty() {
                        saved_document.write().layout.resources.root = root;
                    }
                }
                location.set(Some(next));
                status.set(format!("已重命名为 {name}"));
            }
            Err(error) => status.set(error),
        }
        #[cfg(not(feature = "desktop"))]
        {
            let _ = (current, saved_document, location);
            status.set("当前平台暂不支持重命名本地文件".into());
        }
    } else {
        document.write().layout.document.title = name;
        status.set("文件名已更新，保存时使用此名称".into());
    }
}

#[cfg(feature = "desktop")]
pub(crate) async fn browse_document_dialog() -> Option<PathBuf> {
    let picked = rfd::AsyncFileDialog::new()
        // Keep every format the loader accepts visible in the default filter.
        // Some Linux GTK/portal file choosers make switching away from the
        // first filter difficult or omit the selector altogether.
        .add_filter(
            "Supported Documents",
            &[
                "ipkg", "infdoc", "md", "markdown", "mdown", "mkd", "txt", "idoc",
            ],
        )
        .add_filter("Infinite Workspace", &["ipkg", "infdoc", "idoc"])
        .add_filter("Markdown", &["md", "markdown", "mdown", "mkd"])
        .add_filter("Text", &["txt"])
        .pick_file()
        .await;

    picked.map(|file| file.path().to_path_buf())
}

#[cfg(feature = "desktop")]
pub(crate) async fn browse_import_dialog() -> Option<PathBuf> {
    rfd::AsyncFileDialog::new()
        .add_filter(
            "AnyDoc 支持的文档",
            &[
                "doc", "docx", "docm", "ppt", "pps", "pot", "pptx", "pptm", "ppsx", "ppsm", "xls",
                "xlsx", "xlsm", "xlsb", "odt", "ods", "odp", "rtf", "epub", "csv", "pdf",
            ],
        )
        .pick_file()
        .await
        .map(|file| file.path().to_path_buf())
}

#[cfg(any(feature = "desktop", test))]
fn default_save_target(document: &ProjectDocument) -> SaveAsTarget {
    if document.package.is_some() {
        SaveAsTarget::InfinitePackage
    } else {
        SaveAsTarget::MarkdownProject
    }
}

#[cfg(feature = "desktop")]
fn apply_saved_format(mut document: Signal<ProjectDocument>, location: &DocumentLocation) {
    match location {
        DocumentLocation::Loose { .. } => document.write().package = None,
        DocumentLocation::Package { .. } => {
            document
                .write()
                .package
                .get_or_insert_with(Default::default);
        }
    }
}

#[cfg(feature = "desktop")]
async fn save_document_as_dialog(
    mut document: ProjectDocument,
    resources: ResourceBundle,
    source_location: Option<DocumentLocation>,
    target: Option<SaveAsTarget>,
) -> Result<Option<(DocumentLocation, ProjectDocument)>, String> {
    let name = document_file_name(&document, source_location.as_ref());
    let file_stem = Path::new(&name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let target = target.unwrap_or_else(|| default_save_target(&document));
    match target {
        SaveAsTarget::InfinitePackage => document = document.into_package(),
        SaveAsTarget::MarkdownProject => document.package = None,
    }
    let dialog = match target {
        SaveAsTarget::InfinitePackage => rfd::AsyncFileDialog::new()
            .add_filter("Infinite Workspace", &[storage::PACKAGE_EXTENSION])
            .set_file_name(format!("{file_stem}.{}", storage::PACKAGE_EXTENSION)),
        SaveAsTarget::MarkdownProject => rfd::AsyncFileDialog::new()
            .add_filter("Markdown", &["md"])
            .set_file_name(format!("{file_stem}.md")),
    };
    let picked = dialog.save_file().await;

    let Some(file) = picked else {
        return Ok(None);
    };
    let mut path = file.path().to_path_buf();
    path.set_extension(match target {
        SaveAsTarget::InfinitePackage => storage::PACKAGE_EXTENSION,
        SaveAsTarget::MarkdownProject => "md",
    });

    let location = if storage::is_package_path(&path) {
        let loose_source = source_location
            .as_ref()
            .and_then(|location| match location {
                DocumentLocation::Loose { markdown_path } => Some(markdown_path.as_path()),
                DocumentLocation::Package { .. } => None,
            });
        let package_source = source_location
            .as_ref()
            .and_then(|location| match location {
                DocumentLocation::Package { package_path } => Some(package_path.as_path()),
                DocumentLocation::Loose { .. } => None,
            });
        storage::save_package(
            &path,
            &document,
            Some(&resources),
            loose_source,
            package_source,
        )?;
        DocumentLocation::Package { package_path: path }
    } else {
        storage::save_loose_with_resources(&path, &document, &resources)?;
        DocumentLocation::Loose {
            markdown_path: path,
        }
    };
    Ok(Some((location, document)))
}

#[cfg(any(feature = "desktop", test))]
fn export_file_name(file_name: &str, target: ExportTarget) -> String {
    let suffix = match target {
        ExportTarget::Markdown => ".md",
        ExportTarget::Pdf => ".pdf",
        ExportTarget::Odt => ".odt",
        ExportTarget::Word => ".docx",
        ExportTarget::Png => ".png",
        ExportTarget::Jpeg => ".jpg",
        ExportTarget::LongPng => "-long.png",
    };
    let stem = Path::new(file_name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    format!("{stem}{suffix}")
}

#[cfg(feature = "desktop")]
async fn export_dialog(target: ExportTarget, file_name: &str) -> Result<Option<PathBuf>, String> {
    let extensions: &[&str] = match target {
        ExportTarget::Markdown => &["md"],
        ExportTarget::Pdf => &["pdf"],
        ExportTarget::Odt => &["odt"],
        ExportTarget::Word => &["docx"],
        ExportTarget::Png | ExportTarget::LongPng => &["png"],
        ExportTarget::Jpeg => &["jpg", "jpeg"],
    };
    let picked = rfd::AsyncFileDialog::new()
        .set_file_name(export_file_name(file_name, target))
        .add_filter("Export", extensions)
        .save_file()
        .await;

    let Some(file) = picked else {
        return Ok(None);
    };
    let mut path = file.path().to_path_buf();
    let extension = match target {
        ExportTarget::Markdown => "md",
        ExportTarget::Pdf => "pdf",
        ExportTarget::Odt => "odt",
        ExportTarget::Word => "docx",
        ExportTarget::Png => "png",
        ExportTarget::Jpeg => "jpg",
        ExportTarget::LongPng => "png",
    };
    path.set_extension(extension);

    Ok(Some(path))
}

#[derive(Clone, Copy)]
#[cfg_attr(not(feature = "desktop"), allow(dead_code))]
pub(crate) struct OpenDocumentState {
    pub(crate) active_tab: Signal<RibbonTab>,
    pub(crate) document: Signal<ProjectDocument>,
    pub(crate) saved_document: Signal<ProjectDocument>,
    pub(crate) resources: Signal<ResourceBundle>,
    pub(crate) document_revision: Signal<u64>,
    pub(crate) editor_revision: Signal<u64>,
    pub(crate) current_location: Signal<Option<DocumentLocation>>,
    pub(crate) status_hint: Signal<String>,
    pub(crate) open_dialog_visible: Signal<bool>,
    pub(crate) open_pending: Signal<bool>,
    pub(crate) open_generation: Signal<u64>,
    pub(crate) warning_alert: Signal<Option<String>>,
}

pub(crate) fn handle_open_document_from_path(path_input: String, mut state: OpenDocumentState) {
    #[cfg(feature = "desktop")]
    {
        let trimmed = path_input.trim();
        if trimmed.is_empty() {
            state.status_hint.set("请先输入文件路径".to_string());
            return;
        }

        let path = PathBuf::from(trimmed);
        if (state.open_pending)() {
            return;
        }
        state.open_pending.set(true);
        state.status_hint.set("正在读取文档…".to_string());
        state
            .open_generation
            .with_mut(|value| *value = value.wrapping_add(1));
        let generation = (state.open_generation)();
        let document_revision = (state.document_revision)();
        let editor_revision = (state.editor_revision)();
        let initial_document = state.document.peek().clone();
        spawn(async move {
            let load_path = path.clone();
            let loaded =
                super::super::platform::background::run(move || storage::open_document(&load_path))
                    .await
                    .and_then(|result| result);
            if (state.open_generation)() != generation {
                return;
            }
            state.open_pending.set(false);
            if (state.document_revision)() != document_revision
                || (state.editor_revision)() != editor_revision
                || *state.document.peek() != initial_document
            {
                state
                    .status_hint
                    .set("文档在读取期间发生更改，请重新打开文件".into());
                return;
            }
            match loaded {
                Ok(loaded) => {
                    let mut warnings = loaded.warnings.clone();
                    if warnings
                        .iter()
                        .any(|warning| warning == storage::STALE_LAYOUT_WARNING)
                    {
                        state
                            .warning_alert
                            .set(Some(storage::STALE_LAYOUT_WARNING.to_string()));
                        warnings.retain(|warning| warning != storage::STALE_LAYOUT_WARNING);
                    }
                    state.saved_document.set(loaded.document.clone());
                    state.document.set(loaded.document);
                    state.resources.set(loaded.resources);
                    state
                        .document_revision
                        .with_mut(|revision| *revision = revision.wrapping_add(1));
                    state.editor_revision.set(0);
                    state.current_location.set(Some(loaded.location));
                    let warning_suffix = if warnings.is_empty() {
                        String::new()
                    } else {
                        format!("；{}", warnings.join("；"))
                    };
                    state.status_hint.set(format!(
                        "已打开 {}{}",
                        file_name_or(&path, "文档"),
                        warning_suffix,
                    ));
                    state.open_dialog_visible.set(false);
                    state.active_tab.set(RibbonTab::Home);
                }
                Err(err) => state.status_hint.set(err),
            }
        });
    }

    #[cfg(not(feature = "desktop"))]
    {
        let _ = path_input;
        let _ = state;
        state
            .status_hint
            .set("当前平台暂不支持系统文件对话框".to_string());
    }
}

pub(crate) fn handle_save_document(
    document: Signal<ProjectDocument>,
    resources: Signal<ResourceBundle>,
    current_location: Signal<Option<DocumentLocation>>,
    status_hint: Signal<String>,
    saved_document: Signal<ProjectDocument>,
) {
    spawn(async move {
        save_document_now(
            document,
            resources,
            current_location,
            status_hint,
            saved_document,
        )
        .await;
    });
}

// A caller replacing or closing a document must wait for a successful save, including
// the file picker. Cancellation or failure leaves the current document intact.
pub(crate) async fn save_document_now(
    document: Signal<ProjectDocument>,
    resources: Signal<ResourceBundle>,
    current_location: Signal<Option<DocumentLocation>>,
    mut status_hint: Signal<String>,
    saved_document: Signal<ProjectDocument>,
) -> bool {
    status_hint.set("正在保存…".into());
    if !sync_document_from_editor(document, status_hint).await {
        return false;
    }
    save_current_document(
        document,
        resources,
        current_location,
        status_hint,
        saved_document,
    )
    .await
}

// Flush pending rich-text edits before trusting the Rust dirty state.
pub(crate) async fn sync_document_from_editor(
    mut document: Signal<ProjectDocument>,
    mut status_hint: Signal<String>,
) -> bool {
    let result = super::super::platform::javascript::eval_reply::<Option<String>>(r#"
            if (document.getElementById('infinite-prosemirror-host')) {
                const prepared = window.InfiniteWysiwygEditor?.prepareModeSwitch('infinite-prosemirror-host');
                if (!prepared?.ok || prepared.deferred) return null;
            }
            return window.InfiniteMarkdownEditor?.getValue() ?? null;
        "#).await;
    match result {
        Ok(Some(markdown)) => {
            document.write().markdown = markdown;
            true
        }
        Ok(None) => {
            // The File tab unmounts the editor; the Rust document is authoritative there.
            let mounted = super::super::platform::javascript::eval_reply::<bool>(
                "return !!document.querySelector('.editor-surface');",
            )
            .await;
            if matches!(mounted, Ok(false)) {
                true
            } else {
                status_hint.set("请完成当前输入后再继续操作".into());
                false
            }
        }
        Err(error) => {
            status_hint.set(format!("同步文档失败：{error}"));
            false
        }
    }
}

async fn save_current_document(
    document: Signal<ProjectDocument>,
    resources: Signal<ResourceBundle>,
    current_location: Signal<Option<DocumentLocation>>,
    mut status_hint: Signal<String>,
    #[allow(unused_mut, unused_variables)] mut saved_document: Signal<ProjectDocument>,
) -> bool {
    #[cfg(feature = "desktop")]
    {
        let mut current_location = current_location;
        let current_document = document();
        let source_location = current_location();

        if let Some(location) = source_location.clone() {
            match storage::save_document(&location, &current_document, &resources.read()) {
                Ok(_) => {
                    saved_document.set(current_document.clone());
                    status_hint.set(format!("已保存 {}", file_name_or(location.path(), "文档")));
                    true
                }
                Err(err) => {
                    status_hint.set(err);
                    false
                }
            }
        } else {
            let current_resources = resources.read().clone();
            status_hint.set("请选择保存位置".to_string());
            match save_document_as_dialog(
                current_document.clone(),
                current_resources,
                source_location,
                None,
            )
            .await
            {
                Ok(Some((location, saved_snapshot))) => {
                    apply_saved_format(document, &location);
                    saved_document.set(saved_snapshot);
                    let name = file_name_or(location.path(), "文档");
                    current_location.set(Some(location));
                    status_hint.set(format!("已保存 {name}"));
                    true
                }
                Ok(None) => {
                    status_hint.set("已取消保存".to_string());
                    false
                }
                Err(err) => {
                    status_hint.set(err);
                    false
                }
            }
        }
    }

    #[cfg(not(feature = "desktop"))]
    {
        let _ = document;
        let _ = resources;
        let _ = current_location;
        status_hint.set("当前平台暂不支持系统文件对话框".to_string());
        false
    }
}

pub(crate) fn handle_save_as_document(
    document: Signal<ProjectDocument>,
    resources: Signal<ResourceBundle>,
    current_location: Signal<Option<DocumentLocation>>,
    mut status_hint: Signal<String>,
    target: Option<SaveAsTarget>,
    #[allow(unused_mut, unused_variables)] mut saved_document: Signal<ProjectDocument>,
) {
    #[cfg(feature = "desktop")]
    {
        let mut current_location = current_location;
        let source_location = current_location();
        let current_document = document();
        let current_resources = resources.read().clone();
        status_hint.set("请选择另存位置".to_string());
        spawn(async move {
            match save_document_as_dialog(
                current_document.clone(),
                current_resources,
                source_location,
                target,
            )
            .await
            {
                Ok(Some((location, saved_snapshot))) => {
                    apply_saved_format(document, &location);
                    saved_document.set(saved_snapshot);
                    let name = file_name_or(location.path(), "文档");
                    current_location.set(Some(location));
                    status_hint.set(format!("已另存为 {name}"));
                }
                Ok(None) => status_hint.set("已取消另存为".to_string()),
                Err(err) => status_hint.set(err),
            }
        });
    }

    #[cfg(not(feature = "desktop"))]
    {
        let _ = document;
        let _ = resources;
        let _ = current_location;
        let _ = target;
        status_hint.set("当前平台暂不支持系统文件对话框".to_string());
    }
}

pub(crate) fn handle_export_document(
    target: ExportTarget,
    file_name: String,
    document: Signal<ProjectDocument>,
    global_note_kind: crate::document::NoteKind,
    resources: Signal<ResourceBundle>,
    mut status_hint: Signal<String>,
    #[allow(unused_mut)] mut export_pending: Signal<bool>,
) {
    #[cfg(feature = "desktop")]
    {
        if export_pending() {
            return;
        }
        export_pending.set(true);
        let current_document = document.read().export_snapshot(global_note_kind);
        let current_resources = resources.read().clone();
        status_hint.set("请选择导出位置".to_string());
        spawn(async move {
            match export_dialog(target, &file_name).await {
                Ok(Some(path)) => {
                    status_hint.set(format!("正在生成 {}…", target.label()));
                    let export_path = path.clone();
                    let result = super::super::platform::background::run(
                        move || -> Result<usize, String> {
                            match target {
                                ExportTarget::Markdown => {
                                    std::fs::write(&export_path, &current_document.markdown)
                                        .map_err(|error| format!("导出 Markdown 失败：{error}"))?;
                                    Ok(1)
                                }
                                ExportTarget::Pdf => {
                                    crate::export::export_pdf(
                                        &export_path,
                                        &current_document,
                                        &current_resources,
                                    )?;
                                    Ok(1)
                                }
                                ExportTarget::Word => {
                                    crate::export::export_office(
                                        &export_path,
                                        &current_document,
                                        &current_resources,
                                        crate::export::OfficeFormat::Docx,
                                    )?;
                                    Ok(1)
                                }
                                ExportTarget::Odt => {
                                    crate::export::export_office(
                                        &export_path,
                                        &current_document,
                                        &current_resources,
                                        crate::export::OfficeFormat::Odt,
                                    )?;
                                    Ok(1)
                                }
                                ExportTarget::Png | ExportTarget::Jpeg => {
                                    crate::export::export_images(
                                        &export_path,
                                        &current_document,
                                        &current_resources,
                                        if target == ExportTarget::Png {
                                            crate::export::ImageFormat::Png
                                        } else {
                                            crate::export::ImageFormat::Jpeg
                                        },
                                    )
                                }
                                ExportTarget::LongPng => {
                                    crate::export::export_long_image(
                                        &export_path,
                                        &current_document,
                                        &current_resources,
                                    )?;
                                    Ok(1)
                                }
                            }
                        },
                    )
                    .await
                    .and_then(|result| result);

                    match result {
                        Ok(pages) => {
                            if matches!(target, ExportTarget::Png | ExportTarget::Jpeg) && pages > 1
                            {
                                let stem = path
                                    .file_stem()
                                    .and_then(|stem| stem.to_str())
                                    .unwrap_or("document");
                                let extension = path
                                    .extension()
                                    .and_then(|extension| extension.to_str())
                                    .unwrap_or("png");
                                status_hint.set(format!("已导出 {pages} 页图片：{stem}-1.{extension} 至 {stem}-{pages}.{extension}"));
                            } else {
                                status_hint.set(format!("已导出 {}", file_name_or(&path, "文件")));
                            }
                        }
                        Err(error) => status_hint.set(error),
                    }
                }
                Ok(None) => status_hint.set("已取消导出".to_string()),
                Err(err) => status_hint.set(err),
            }
            export_pending.set(false);
        });
    }

    #[cfg(not(feature = "desktop"))]
    {
        let _ = target;
        let _ = file_name;
        let _ = global_note_kind;
        let _ = document;
        let _ = resources;
        let _ = export_pending;
        status_hint.set("当前平台暂不支持系统文件对话框".to_string());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn markdown_and_package_documents_have_distinct_default_save_formats() {
        let document = ProjectDocument::new(String::new());
        assert!(default_save_target(&document) == SaveAsTarget::MarkdownProject);
        assert_eq!(document_file_name(&document, None), "未命名文档.md");
        let package = document.into_package();
        assert!(default_save_target(&package) == SaveAsTarget::InfinitePackage);
        assert_eq!(document_file_name(&package, None), "未命名文档.ipkg");
    }

    #[cfg(feature = "desktop")]
    #[test]
    fn saving_an_open_markdown_file_writes_its_path_without_a_package_or_picker() {
        fn app() -> Element {
            use std::{
                future::Future,
                task::{Context, Poll, Waker},
            };
            let directory = std::env::temp_dir()
                .join(format!("infinite-standalone-save-{}", std::process::id()));
            std::fs::create_dir_all(&directory).unwrap();
            let path = directory.join("notes.md");
            std::fs::write(&path, "原文").unwrap();
            let mut document = use_signal(|| storage::open_document(&path).unwrap().document);
            let saved = use_signal(|| document.peek().clone());
            let resources = use_signal(ResourceBundle::default);
            let location = use_signal(|| {
                Some(DocumentLocation::Loose {
                    markdown_path: path.clone(),
                })
            });
            let status = use_signal(String::new);
            document.write().markdown = "保存后的正文".into();
            let mut save = std::pin::pin!(save_current_document(
                document, resources, location, status, saved
            ));
            assert!(matches!(
                save.as_mut().poll(&mut Context::from_waker(Waker::noop())),
                Poll::Ready(true)
            ));
            assert_eq!(std::fs::read_to_string(&path).unwrap(), "保存后的正文");
            assert!(document.peek().package.is_none());
            assert_eq!(*saved.peek(), *document.peek());
            assert_eq!(location.peek().as_ref().unwrap().path(), path);
            assert!(!path.with_extension("ipkg").exists());
            // The same storage path is used by the automatic-save timer.
            document.write().markdown = "自动保存后的正文".into();
            storage::save_document(
                location.peek().as_ref().unwrap(),
                &document.peek(),
                &resources.peek(),
            )
            .unwrap();
            let reopened = storage::open_document(&path).unwrap();
            assert_eq!(reopened.document.markdown, "自动保存后的正文");
            assert!(reopened.document.package.is_none());
            assert!(!path.with_extension("ipkg").exists());
            std::fs::remove_dir_all(directory).unwrap();
            rsx! {}
        }
        VirtualDom::new(app).rebuild_in_place();
    }

    #[test]
    fn file_names_follow_the_path_and_all_exports_share_the_same_stem() {
        let mut document = ProjectDocument::new_package(String::new());
        assert_eq!(document_file_name(&document, None), "未命名文档.ipkg");
        document.layout.document.title = "导入文件.v2".into();
        assert_eq!(document_file_name(&document, None), "导入文件.v2.ipkg");
        document.layout.document.title = "会议记录.ipkg".into();
        assert_eq!(document_file_name(&document, None), "会议记录.ipkg");
        let location = DocumentLocation::Package {
            package_path: std::path::PathBuf::from("/tmp/实际文件.v2.ipkg"),
        };
        let name = document_file_name(&document, Some(&location));
        assert_eq!(name, "实际文件.v2.ipkg");
        for (target, expected) in [
            (ExportTarget::Markdown, "实际文件.v2.md"),
            (ExportTarget::Pdf, "实际文件.v2.pdf"),
            (ExportTarget::Word, "实际文件.v2.docx"),
            (ExportTarget::Odt, "实际文件.v2.odt"),
            (ExportTarget::Png, "实际文件.v2.png"),
            (ExportTarget::Jpeg, "实际文件.v2.jpg"),
            (ExportTarget::LongPng, "实际文件.v2-long.png"),
        ] {
            assert_eq!(export_file_name(&name, target), expected);
        }
        assert_eq!(
            normalize_file_name("新的名称", "ipkg").unwrap(),
            "新的名称.ipkg"
        );
        for name in ["", "../escape", "C:\\escape", "a/b", "wrong.pdf", "a."] {
            assert!(normalize_file_name(name, "ipkg").is_err(), "{name}");
        }
    }
}
