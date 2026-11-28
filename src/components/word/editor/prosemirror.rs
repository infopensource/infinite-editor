use crate::document::{NoteKind, ProjectDocument, ResourceBundle};
use crate::engine::{EditorMode, ParserGateway};
use dioxus::prelude::*;
use std::sync::atomic::{AtomicU64, Ordering};

use super::{MARKDOWN_DOCUMENT_BRIDGE_ID, PAGE_STATUS_BRIDGE_ID, SELECTION_STATUS_BRIDGE_ID};
use crate::document::render::{embedded_font_css, escape_css_string};

pub(crate) const PROSEMIRROR_HOST_ID: &str = "infinite-prosemirror-host";
static NEXT_MOUNT_ID: AtomicU64 = AtomicU64::new(1);

pub(crate) fn run_command(command: String) {
    let command = serde_json::to_string(&command).unwrap_or_else(|_| "\"\"".to_string());
    let script =
        format!("window.InfiniteWysiwygEditor?.command('{PROSEMIRROR_HOST_ID}', {command});");
    let _ = document::eval(&script);
}

pub(crate) fn set_document(
    markdown: String,
    document_revision: u64,
    edit_revision: u64,
    selection: Option<(usize, usize)>,
) {
    spawn(async move {
        let view_epoch = document::eval(&format!(
            "return window.InfiniteWysiwygEditor?.viewEpoch('{PROSEMIRROR_HOST_ID}') ?? null;"
        ))
        .join::<Option<u64>>()
        .await
        .unwrap_or(None);
        let update = super::super::platform::background::run(move || {
            let ast = ParserGateway::markdown_rs()
                .parse_infinite_ast(&markdown)
                .map_err(|error| error.message)?;
            let selection = selection
                .map(|(anchor, head)| serde_json::json!({ "anchor": anchor, "head": head }));
            serde_json::to_string(&serde_json::json!({
                "ast": ast, "markdown": markdown, "documentRevision": document_revision,
                "editRevision": edit_revision, "selection": selection,
                "viewEpoch": view_epoch,
            }))
            .map_err(|error| error.to_string())
        })
        .await;
        if let Ok(Ok(update)) = update {
            let _ = document::eval(&format!(
                "window.InfiniteWysiwygEditor?.setDocument('{PROSEMIRROR_HOST_ID}', {update});"
            ));
        }
    });
}

fn mount_editor(
    markdown: String,
    resources: ResourceBundle,
    document_revision: u64,
    edit_revision: u64,
    mut error: Signal<Option<String>>,
    mut loading: Signal<bool>,
    on_mount_result: EventHandler<(EditorMode, u64, bool)>,
    mount_id: u64,
) {
    spawn(async move {
        loading.set(true);
        let prepared = super::super::platform::background::run(move || {
            let ast = ParserGateway::markdown_rs()
                .parse_infinite_ast(&markdown)
                .map_err(|error| error.message)?;
            serde_json::to_string(&serde_json::json!({
                "host_id": PROSEMIRROR_HOST_ID, "bridge_id": MARKDOWN_DOCUMENT_BRIDGE_ID,
                "page_status_bridge_id": PAGE_STATUS_BRIDGE_ID,
                "selection_status_bridge_id": SELECTION_STATUS_BRIDGE_ID,
                "ast": ast, "markdown": markdown, "resources": resources.entries(),
                "document_revision": document_revision, "edit_revision": edit_revision,
                "mount_id": mount_id,
            }))
            .map_err(|error| error.to_string())
        })
        .await
        .and_then(|result| result);
        let config = match prepared {
            Ok(config) => config,
            Err(message) => {
                loading.set(false);
                error.set(Some(message));
                on_mount_result.call((EditorMode::Wysiwyg, document_revision, false));
                return;
            }
        };
        let script = format!(
            r#"
                // Allow the loading state to paint before mounting the editable DOM.
                await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
                const mount = async () => {{
                    const result = window.InfiniteWysiwygEditor.mount({config});
                    if (!result?.ok) return result;
                    return await window.InfiniteWysiwygEditor.whenReady('{PROSEMIRROR_HOST_ID}', {mount_id});
                }};
                const isReady = () => window.InfiniteWysiwygEditor && window.InfiniteMarkdownEditor;
                if (isReady()) return JSON.stringify(await mount());
                return await new Promise((resolve) => {{
                    const events = ['infinite-wysiwyg-editor-ready', 'infinite-markdown-editor-ready'];
                    const cleanup = () => {{
                        clearTimeout(timeout);
                        for (const event of events) window.removeEventListener(event, ready);
                    }};
                    const ready = async () => {{
                        if (!isReady()) return;
                        cleanup();
                        resolve(JSON.stringify(await mount()));
                    }};
                    const timeout = setTimeout(() => {{
                        cleanup();
                        resolve(JSON.stringify({{ ok: false, error: '编辑内核或文档控制器在 5 秒内未就绪' }}));
                    }}, 5000);
                    for (const event of events) window.addEventListener(event, ready);
                    ready();
                }});
            "#,
        );
        let result = document::eval(&script).join::<String>().await;
        loading.set(false);
        let mut ok = false;
        match result
            .map_err(|eval_error| eval_error.to_string())
            .and_then(|json| {
                serde_json::from_str::<serde_json::Value>(&json).map_err(|e| e.to_string())
            }) {
            Ok(value) if value.get("ok").and_then(serde_json::Value::as_bool) == Some(true) => {
                error.set(None);
                ok = true;
            }
            Ok(value)
                if value.get("cancelled").and_then(serde_json::Value::as_bool) == Some(true) =>
            {
                return
            }
            Ok(value) => error.set(Some(
                value
                    .get("error")
                    .and_then(serde_json::Value::as_str)
                    .unwrap_or("WYSIWYG 初始化失败")
                    .to_string(),
            )),
            Err(message) => error.set(Some(format!("WYSIWYG 通信失败：{message}"))),
        }
        on_mount_result.call((EditorMode::Wysiwyg, document_revision, ok));
    });
}

#[component]
pub(crate) fn ProseMirrorSurface(
    document: ReadSignal<ProjectDocument>,
    resources: ReadSignal<ResourceBundle>,
    document_revision: ReadSignal<u64>,
    editor_revision: ReadSignal<u64>,
    page_style: String,
    seamless: bool,
    default_note_kind: NoteKind,
    loading: Signal<bool>,
    on_mount_result: EventHandler<(EditorMode, u64, bool)>,
) -> Element {
    let mount_id = use_hook(|| NEXT_MOUNT_ID.fetch_add(1, Ordering::Relaxed));
    let error = use_signal(|| None::<String>);
    let mut synchronized_document = use_signal(|| Some(document_revision()));
    let layout = use_memo(move || document.read().layout.clone());
    let font_css = use_memo(move || embedded_font_css(&layout.read(), &resources.read()));
    let typography = layout.read().typography.clone();
    let default_note_kind = default_note_kind.as_str();
    let surface_style = format!(
        "{page_style} --document-note-default: {default_note_kind}; --document-font-family: \"{}\"; --document-font-size: {:.3}pt; --document-line-height: {:.3}; --document-paragraph-spacing: {:.3}pt;",
        escape_css_string(&typography.body_font),
        typography.body_font_size_pt,
        typography.line_height,
        typography.paragraph_spacing_pt,
    );

    use_effect(move || {
        let revision = document_revision();
        if synchronized_document() == Some(revision) {
            return;
        }
        synchronized_document.set(Some(revision));
        set_document(
            document.read().markdown.clone(),
            revision,
            editor_revision(),
            None,
        );
    });

    use_effect(move || {
        let resources_json =
            serde_json::to_string(resources.read().entries()).unwrap_or_else(|_| "{}".to_string());
        let script = format!(
            "window.InfiniteWysiwygEditor?.setResources('{PROSEMIRROR_HOST_ID}', {resources_json});"
        );
        let _ = document::eval(&script);
    });

    use_drop(move || {
        let _ = document::eval(&format!(
            "window.InfiniteWysiwygEditor?.destroy('{PROSEMIRROR_HOST_ID}', {mount_id});"
        ));
    });

    rsx! {
        section {
            class: if seamless { "infinite-pm-surface seamless" } else { "infinite-pm-surface paged" },
            style: surface_style,
            if !font_css.read().is_empty() {
                style { "{font_css}" }
            }
            article {
                class: if seamless { "document-page seamless-page infinite-pm-page" } else { "document-page infinite-pm-page" },
                div {
                    id: PROSEMIRROR_HOST_ID,
                    class: "document-page-content infinite-pm-host",
                    onmounted: move |_| mount_editor(
                        document.peek().markdown.clone(),
                        resources.read().clone(),
                        document_revision(),
                        editor_revision(),
                        error,
                        loading,
                        on_mount_result,
                        mount_id,
                    ),
                }
                if let Some(message) = error() {
                    div { class: "infinite-pm-error", "{message}" }
                }
            }
        }
    }
}
