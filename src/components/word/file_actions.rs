use super::file_backstage::{ExportTarget, SaveAsTarget};
use super::RibbonTab;
use crate::document::{ProjectDocument, ResourceBundle};
#[cfg(feature = "desktop")]
use crate::storage;
use crate::storage::DocumentLocation;
use dioxus::prelude::*;
use std::path::Path;
#[cfg(feature = "desktop")]
use std::path::PathBuf;

pub(super) fn file_name_or(path: &Path, fallback: &str) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(fallback)
        .to_string()
}

#[cfg(feature = "desktop")]
pub(super) async fn browse_document_dialog() -> Option<PathBuf> {
    let picked = rfd::AsyncFileDialog::new()
        // Keep every format the loader accepts visible in the default filter.
        // Some Linux GTK/portal file choosers make switching away from the
        // first filter difficult or omit the selector altogether.
        .add_filter(
            "Supported Documents",
            &["infdoc", "md", "markdown", "mdown", "mkd", "txt", "idoc"],
        )
        .add_filter("Infinite Document", &["infdoc", "idoc"])
        .add_filter("Markdown", &["md", "markdown", "mdown", "mkd"])
        .add_filter("Text", &["txt"])
        .pick_file()
        .await;

    picked.map(|file| file.path().to_path_buf())
}

#[cfg(feature = "desktop")]
pub(super) async fn browse_import_dialog() -> Option<PathBuf> {
    rfd::AsyncFileDialog::new()
        .add_filter("AnyDoc 支持的文档", &[
            "doc", "docx", "docm", "ppt", "pps", "pot", "pptx", "pptm", "ppsx",
            "ppsm", "xls", "xlsx", "xlsm", "xlsb", "odt", "ods", "odp", "rtf",
            "epub", "csv", "pdf",
        ])
        .pick_file()
        .await
        .map(|file| file.path().to_path_buf())
}

#[cfg(feature = "desktop")]
async fn save_document_as_dialog(
    document: ProjectDocument,
    resources: ResourceBundle,
    source_location: Option<DocumentLocation>,
    target: Option<SaveAsTarget>,
) -> Result<Option<DocumentLocation>, String> {
    let title = document.layout.document.title.trim();
    let file_stem = if title.is_empty() { "document".to_string() } else {
        title.chars().map(|ch| if ch.is_control() || "<>:\"/\\|?*".contains(ch) { '_' } else { ch }).collect::<String>()
    };
    let dialog = match target {
        Some(SaveAsTarget::InfiniteDocument) => rfd::AsyncFileDialog::new()
            .add_filter("Infinite Document", &["infdoc"])
            .set_file_name(format!("{file_stem}.infdoc")),
        Some(SaveAsTarget::MarkdownProject) => rfd::AsyncFileDialog::new()
            .add_filter("Markdown", &["md"])
            .set_file_name(format!("{file_stem}.md")),
        None => rfd::AsyncFileDialog::new()
            .add_filter("Markdown", &["md"])
            .add_filter("Infinite Document", &["infdoc"])
            .set_file_name(format!("{file_stem}.md")),
    };
    let picked = dialog.save_file().await;

    let Some(file) = picked else {
        return Ok(None);
    };
    let mut path = file.path().to_path_buf();
    match target {
        Some(SaveAsTarget::InfiniteDocument) => {
            path.set_extension("infdoc");
        }
        Some(SaveAsTarget::MarkdownProject) => {
            path.set_extension("md");
        }
        None => {}
    }

    let location = if path
        .extension()
        .and_then(|value| value.to_str())
        .is_some_and(|extension| extension.eq_ignore_ascii_case("infdoc"))
    {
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
    Ok(Some(location))
}

#[cfg(feature = "desktop")]
async fn export_dialog(target: ExportTarget) -> Result<Option<PathBuf>, String> {
    let (name, extensions): (&str, &[&str]) = match target {
        ExportTarget::Markdown => ("document.md", &["md"]),
        ExportTarget::Pdf => ("document.pdf", &["pdf"]),
        ExportTarget::Odt => ("document.odt", &["odt"]),
        ExportTarget::Word => ("document.docx", &["docx"]),
        ExportTarget::Png => ("document.png", &["png"]),
        ExportTarget::Jpeg => ("document.jpg", &["jpg", "jpeg"]),
        ExportTarget::LongPng => ("document-long.png", &["png"]),
    };

    let picked = rfd::AsyncFileDialog::new()
        .set_file_name(name)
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
pub(super) struct OpenDocumentState {
    pub(super) active_tab: Signal<RibbonTab>,
    pub(super) document: Signal<ProjectDocument>,
    pub(super) saved_document: Signal<ProjectDocument>,
    pub(super) resources: Signal<ResourceBundle>,
    pub(super) document_revision: Signal<u64>,
    pub(super) editor_revision: Signal<u64>,
    pub(super) current_location: Signal<Option<DocumentLocation>>,
    pub(super) status_hint: Signal<String>,
    pub(super) open_dialog_visible: Signal<bool>,
    pub(super) open_pending: Signal<bool>,
    pub(super) open_generation: Signal<u64>,
    pub(super) warning_alert: Signal<Option<String>>,
}

pub(super) fn handle_open_document_from_path(
    path_input: String,
    read_only_mode: bool,
    auto_detect_encoding: bool,
    mut state: OpenDocumentState,
) {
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
            let loaded = super::background::run(move || storage::open_document(&load_path))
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
                state.status_hint.set("文档在读取期间发生更改，请重新打开文件".into());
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
                    let mode = if read_only_mode {
                        "只读"
                    } else {
                        "可编辑"
                    };
                    let encoding = if auto_detect_encoding {
                        "自动编码"
                    } else {
                        "UTF-8"
                    };
                    let warning_suffix = if warnings.is_empty() {
                        String::new()
                    } else {
                        format!("；{}", warnings.join("；"))
                    };
                    state.status_hint.set(format!(
                        "已打开 {}（{}，{}）{}",
                        file_name_or(&path, "文档"),
                        mode,
                        encoding,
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
        let _ = read_only_mode;
        let _ = auto_detect_encoding;
        let _ = state;
        state
            .status_hint
            .set("当前平台暂不支持系统文件对话框".to_string());
    }
}

pub(super) fn handle_save_document(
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
pub(super) async fn save_document_now(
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
    save_current_document(document, resources, current_location, status_hint, saved_document).await
}

// Flush pending rich-text edits before trusting the Rust dirty state.
pub(super) async fn sync_document_from_editor(
    mut document: Signal<ProjectDocument>,
    mut status_hint: Signal<String>,
) -> bool {
    let result = super::javascript::eval_reply::<Option<String>>(r#"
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
            let mounted = super::javascript::eval_reply::<bool>("return !!document.querySelector('.editor-surface');")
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

        if let Some(location) = current_location() {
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
            match save_document_as_dialog(current_document.clone(), current_resources, None, None)
                .await
            {
                Ok(Some(location)) => {
                    saved_document.set(current_document.clone());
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

pub(super) fn handle_save_as_document(
    document: Signal<ProjectDocument>,
    resources: Signal<ResourceBundle>,
    current_location: Signal<Option<DocumentLocation>>,
    mut status_hint: Signal<String>,
    target: Option<SaveAsTarget>,
    #[allow(unused_mut, unused_variables)]
    mut saved_document: Signal<ProjectDocument>,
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
                Ok(Some(location)) => {
                        saved_document.set(current_document.clone());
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

pub(super) fn handle_export_document(
    target: ExportTarget,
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
            match export_dialog(target).await {
                Ok(Some(path)) => {
                    status_hint.set(format!("正在生成 {}…", target.label()));
                    let export_path = path.clone();
                    let result = super::background::run(move || -> Result<usize, String> {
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
                            ExportTarget::Png | ExportTarget::Jpeg => crate::export::export_images(
                                &export_path,
                                &current_document,
                                &current_resources,
                                if target == ExportTarget::Png {
                                    crate::export::ImageFormat::Png
                                } else {
                                    crate::export::ImageFormat::Jpeg
                                },
                            ),
                            ExportTarget::LongPng => {
                                crate::export::export_long_image(
                                    &export_path,
                                    &current_document,
                                    &current_resources,
                                )?;
                                Ok(1)
                            }
                        }
                    })
                    .await
                    .and_then(|result| result);

                    match result {
                        Ok(pages) => {
                            if matches!(target, ExportTarget::Png | ExportTarget::Jpeg) && pages > 1 {
                                let stem = path.file_stem().and_then(|stem| stem.to_str()).unwrap_or("document");
                                let extension = path.extension().and_then(|extension| extension.to_str()).unwrap_or("png");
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
        let _ = global_note_kind;
        let _ = document;
        let _ = resources;
        let _ = export_pending;
        status_hint.set("当前平台暂不支持系统文件对话框".to_string());
    }
}
