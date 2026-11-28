//! Editor bridge messages and mode-switch coordination.
use crate::document::ProjectDocument;
use crate::engine::EditorMode;
use dioxus::prelude::*;

#[derive(Debug, serde::Deserialize)]
pub(crate) struct MarkdownChangeEnvelope {
    pub document_revision: u64,
    pub edit_revision: u64,
    #[serde(default)]
    pub origin: Option<String>,
    #[serde(default)]
    pub selection: Option<MarkdownSelection>,
    pub markdown: String,
    #[serde(default)]
    pub page_furniture: Option<crate::document::PageFurnitureSettings>,
}

#[derive(Debug, serde::Deserialize)]
pub(crate) struct MarkdownSelection {
    pub anchor: usize,
    pub head: usize,
}

#[derive(Debug, serde::Deserialize)]
pub(crate) struct PageStatus {
    pub current: usize,
    pub total: usize,
}

#[cfg(feature = "desktop")]
#[derive(Debug, serde::Deserialize)]
pub(crate) struct ClipboardPasteRequest {
    pub request_id: u64,
}

// JS owns transition tickets; Rust only commits the accepted snapshot to UI
// signals. The previous view stays usable if preparation or communication fails.
pub(crate) fn request_editor_mode(
    target: EditorMode,
    mut editor_mode: Signal<EditorMode>,
    mut pending: Signal<Option<(EditorMode, EditorMode, u64)>>,
    mut document: Signal<ProjectDocument>,
    document_revision: Signal<u64>,
    mut editor_revision: Signal<u64>,
    mut status_hint: Signal<String>,
) {
    if editor_mode() == target || pending().is_some() {
        return;
    }
    let expected_revision = document_revision();
    let source = editor_mode();
    let name = if target == EditorMode::MarkdownSource {
        "source"
    } else {
        "wysiwyg"
    };
    spawn(async move {
        let result = document::eval(&format!(
            "return JSON.stringify(window.InfiniteMarkdownEditor?.requestModeSwitch('{name}') ?? {{ ok: false, error: '编辑调度器尚未就绪' }});"
        )).join::<String>().await
            .map_err(|error| error.to_string())
            .and_then(|json| serde_json::from_str::<serde_json::Value>(&json).map_err(|error| error.to_string()));
        match result {
            Ok(value)
                if value.get("ok").and_then(serde_json::Value::as_bool) == Some(true)
                    && value
                        .get("document_revision")
                        .and_then(serde_json::Value::as_u64)
                        == Some(expected_revision)
                    && document_revision() == expected_revision
                    && editor_mode() == source =>
            {
                if let Some(revision) = value
                    .get("edit_revision")
                    .and_then(serde_json::Value::as_u64)
                {
                    // A bridge event may have delivered a newer edit while the
                    // mode-switch response was in flight. Never roll it back.
                    if revision >= editor_revision() {
                        if let Some(markdown) =
                            value.get("markdown").and_then(serde_json::Value::as_str)
                        {
                            document.write().markdown = markdown.to_string();
                        }
                        editor_revision.set(revision);
                    }
                }
                pending.set(Some((source, target, expected_revision)));
                editor_mode.set(target);
            }
            Ok(value) => {
                if let Some(id) = value.get("switch_id").and_then(serde_json::Value::as_u64) {
                    let _ = document::eval(&format!(
                        "window.InfiniteMarkdownEditor?.cancelModeSwitch({id});"
                    ));
                }
                status_hint.set(
                    value
                        .get("error")
                        .and_then(serde_json::Value::as_str)
                        .unwrap_or("编辑器正在切换或输入尚未完成，请稍后重试")
                        .to_string(),
                );
            }
            Err(error) => status_hint.set(format!("切换编辑模式失败：{error}")),
        }
    });
}

pub(crate) fn run_markdown_command(command: String) {
    let command = serde_json::to_string(&command).unwrap_or_else(|_| "\"\"".into());
    let script = format!("window.InfiniteMarkdownEditor?.command({command});");
    let _ = document::eval(&script);
}
