use crate::components::ui::loading_dialog::LoadingDialog;
use crate::config::{
    MIN_PAGE_CONTENT_WIDTH_MM, RULER_MAJOR_STEP_MM, RULER_MID_STEP_MM, RULER_MINOR_STEP_MM,
};
use crate::document::{
    NoteKind, Orientation, PageMargins, PaperMode, ProjectDocument, ResourceBundle,
};
use crate::engine::EditorMode;
use dioxus::prelude::*;

use super::document_layout::{resolved_paper_size, ruler_position_percent};
use super::document_renderer::render_html_with_page_breaks;
use super::prosemirror_surface::ProseMirrorSurface;
use super::{
    CLIPBOARD_PASTE_BRIDGE_ID, MARKDOWN_DOCUMENT_BRIDGE_ID, PAGE_STATUS_BRIDGE_ID,
    SELECTION_STATUS_BRIDGE_ID,
};

const MARKDOWN_EDITOR_HOST_ID: &str = "markdown-editor-host";
const MARKDOWN_PREVIEW_ID: &str = "markdown-math-preview";
const MARKDOWN_PREVIEW_STAGING_ID: &str = "markdown-math-preview-staging";
const MARKDOWN_PREVIEW_PANE_ID: &str = "markdown-preview-pane";
const MARKDOWN_WORKSPACE_ID: &str = "markdown-workspace";
const MARKDOWN_SPLITTER_ID: &str = "markdown-splitter";

fn mount_markdown_splitter() {
    spawn(async move {
        let script = format!(
            r#"
                const workspace = document.getElementById('{MARKDOWN_WORKSPACE_ID}');
                const splitter = document.getElementById('{MARKDOWN_SPLITTER_ID}');
                if (!workspace || !splitter || splitter.dataset.ready === 'true') return;
                splitter.dataset.ready = 'true';

                const setRatio = (ratio) => {{
                    const next = Math.max(15, Math.min(85, ratio));
                    workspace.style.setProperty('--markdown-editor-ratio', `${{next}}%`);
                    splitter.setAttribute('aria-valuenow', String(Math.round(next)));
                }};
                const ratioFromPointer = (event) => {{
                    const bounds = workspace.getBoundingClientRect();
                    const splitterCenter = splitter.getBoundingClientRect().width / 2;
                    setRatio(((event.clientX - bounds.left - splitterCenter) / bounds.width) * 100);
                }};

                splitter.addEventListener('pointerdown', (event) => {{
                    event.preventDefault();
                    splitter.setPointerCapture(event.pointerId);
                    splitter.classList.add('dragging');
                    document.body.classList.add('markdown-split-resizing');
                    ratioFromPointer(event);
                }});
                splitter.addEventListener('pointermove', (event) => {{
                    if (splitter.hasPointerCapture(event.pointerId)) ratioFromPointer(event);
                }});
                const stopDragging = (event) => {{
                    if (splitter.hasPointerCapture(event.pointerId)) {{
                        splitter.releasePointerCapture(event.pointerId);
                    }}
                    splitter.classList.remove('dragging');
                    document.body.classList.remove('markdown-split-resizing');
                }};
                splitter.addEventListener('pointerup', stopDragging);
                splitter.addEventListener('pointercancel', stopDragging);
                splitter.addEventListener('dblclick', () => setRatio(50));
            "#
        );
        let _ = document::eval(&script).await;
    });
}

fn render_markdown_preview(resources: ResourceBundle, document_revision: u64, edit_revision: u64) {
    spawn(async move {
        let resources = serde_json::to_string(resources.entries()).unwrap_or_else(|_| "{}".into());
        let script = format!(
            r#"
                // Scrolling belongs to the two panes' lifecycle, not to math
                // rendering. Register it even while renderer scripts load.
                await new Promise(requestAnimationFrame);
                window.InfiniteMarkdownEditor?.syncPreview(
                    '{MARKDOWN_EDITOR_HOST_ID}', '{MARKDOWN_PREVIEW_PANE_ID}'
                );
                const render = async () => {{
                    // Dioxus may run the effect before the preview host from the
                    // same render pass is committed. The live host itself stays
                    // stable; only the already-rendered staging tree is swapped.
                    await new Promise(requestAnimationFrame);
                    const root = document.getElementById('{MARKDOWN_PREVIEW_ID}');
                    const staging = document.getElementById('{MARKDOWN_PREVIEW_STAGING_ID}');
                    if (!root || !staging) return {{ ok: false, error: '找不到 Markdown 预览节点' }};
                    const result = window.InfiniteDocumentRenderer.updatePreview(
                        root,
                        staging.innerHTML,
                        {resources},
                        {{ documentRevision: {document_revision}, editRevision: {edit_revision} }}
                    );
                    if (result?.ok) root.closest('.markdown-preview-pane')?.classList.add('preview-ready');
                    window.InfiniteMarkdownEditor?.syncPreview(
                        '{MARKDOWN_EDITOR_HOST_ID}',
                        '{MARKDOWN_PREVIEW_PANE_ID}'
                    );
                    return result;
                }};
                if (window.InfiniteMathRenderer && window.InfiniteDocumentRenderer?.updatePreview) {{
                    return JSON.stringify(await render());
                }}
                return await new Promise((resolve) => {{
                    const ready = async () => {{
                        if (!window.InfiniteMathRenderer || !window.InfiniteDocumentRenderer?.updatePreview) return;
                        window.removeEventListener('infinite-math-renderer-ready', ready);
                        window.removeEventListener('infinite-document-renderer-ready', ready);
                        resolve(JSON.stringify(await render()));
                    }};
                    window.addEventListener('infinite-math-renderer-ready', ready);
                    window.addEventListener('infinite-document-renderer-ready', ready);
                    ready();
                }});
            "#
        );
        let _ = document::eval(&script).join::<String>().await;
    });
}

fn report_editor_result(
    operation: &str,
    result: Result<String, dioxus::document::EvalError>,
    mut editor_error: Signal<Option<String>>,
) {
    let parsed = result.map_err(|error| error.to_string()).and_then(|json| {
        serde_json::from_str::<serde_json::Value>(&json).map_err(|error| error.to_string())
    });

    match parsed {
        Ok(value) if value.get("ok").and_then(|ok| ok.as_bool()) == Some(true) => {
            editor_error.set(None);
        }
        Ok(value) => {
            let message = value
                .get("error")
                .and_then(|error| error.as_str())
                .unwrap_or("未知 JavaScript 错误")
                .to_string();
            eprintln!("CodeMirror {operation}失败: {message}");
            editor_error.set(Some(message));
        }
        Err(message) => {
            eprintln!("CodeMirror {operation}通信失败: {message}");
            editor_error.set(Some(message));
        }
    }
}

fn mount_markdown_editor(
    initial_value: String,
    document_revision: u64,
    editor_error: Signal<Option<String>>,
    mut loading: Signal<bool>,
) {
    loading.set(true);
    spawn(async move {
        let initial_value = serde_json::to_string(&initial_value).unwrap_or_else(|_| "\"\"".into());
        let script = format!(
            r#"
                await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
                const mount = () => {{
                    // The Markdown controller owns the history for both editing
                    // surfaces. Mounting source mode only attaches a new view to
                    // that persistent document session.
                    return window.InfiniteMarkdownEditor.mount(
                        '{host_id}', '{bridge_id}', {initial_value}, {document_revision},
                        '{MARKDOWN_PREVIEW_PANE_ID}'
                    );
                }};
                if (window.InfiniteMarkdownEditor) return JSON.stringify(mount());

                return await new Promise((resolve) => {{
                    const ready = () => {{
                        clearTimeout(timeout);
                        resolve(JSON.stringify(mount()));
                    }};
                    const timeout = setTimeout(() => {{
                        window.removeEventListener('infinite-markdown-editor-ready', ready);
                        resolve(JSON.stringify({{
                            ok: false,
                            error: 'CodeMirror 脚本在 5 秒内未就绪'
                        }}));
                    }}, 5000);
                    window.addEventListener('infinite-markdown-editor-ready', ready, {{ once: true }});
                }});
            "#,
            host_id = MARKDOWN_EDITOR_HOST_ID,
            bridge_id = MARKDOWN_DOCUMENT_BRIDGE_ID,
        );

        let result = document::eval(&script).join::<String>().await;
        loading.set(false);
        report_editor_result("初始化", result, editor_error);
    });
}

#[component]
pub fn EditorSurface(
    editor_mode: EditorMode,
    markdown_preview_open: bool,
    document: ReadSignal<ProjectDocument>,
    resources: ReadSignal<ResourceBundle>,
    document_revision: ReadSignal<u64>,
    editor_revision: ReadSignal<u64>,
    on_markdown_change: EventHandler<String>,
    on_clipboard_paste: EventHandler<String>,
    on_page_status_change: EventHandler<String>,
    on_selection_status_change: EventHandler<String>,
    paper_mode: PaperMode,
    custom_width_mm: f32,
    custom_height_mm: f32,
    orientation: Orientation,
    margins: PageMargins,
    show_ruler: bool,
    default_note_kind: NoteKind,
    on_left_margin_change: EventHandler<f32>,
    on_right_margin_change: EventHandler<f32>,
) -> Element {
    let editor_error = use_signal(|| None::<String>);
    let source_loading = use_signal(|| true);
    let rich_loading = use_signal(|| true);

    let preview_source = use_memo(move || document.read().markdown.clone());
    let preview_html = use_resource(use_reactive!(|(editor_mode, markdown_preview_open)| {
        let source = preview_source();
        async move {
            if editor_mode != EditorMode::MarkdownSource || !markdown_preview_open {
                return String::new();
            }
            if source.trim().is_empty() {
                return r#"<p class="markdown-preview-placeholder">预览区</p>"#.to_string();
            }
            super::background::run(move || render_html_with_page_breaks(&source))
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_else(|| "<p>渲染失败</p>".to_string())
        }
    }));
    let rendered_html = preview_html.read().as_ref().cloned().unwrap_or_default();

    let paper_size =
        resolved_paper_size(paper_mode, custom_width_mm, custom_height_mm, orientation);

    use_effect(use_reactive!(|(editor_mode, markdown_preview_open)| {
        if editor_mode == EditorMode::MarkdownSource
            && markdown_preview_open
            && preview_html().is_some()
        {
            render_markdown_preview(
                resources.read().clone(),
                document_revision(),
                editor_revision(),
            );
        }
    }));

    if editor_mode == EditorMode::MarkdownSource {
        let markdown_layout_class = if markdown_preview_open {
            "markdown-workspace with-preview"
        } else {
            "markdown-workspace immersive"
        };

        return rsx! {
            LoadingDialog {
                active: source_loading,
                title: "正在准备源码编辑器",
                description: "正在恢复文档内容和编辑位置…",
            }
            textarea {
                id: MARKDOWN_DOCUMENT_BRIDGE_ID,
                class: "markdown-editor-bridge",
                oninput: move |evt| on_markdown_change.call(evt.value()),
            }
            textarea {
                id: CLIPBOARD_PASTE_BRIDGE_ID,
                class: "markdown-editor-bridge",
                "data-native-clipboard": cfg!(feature = "desktop"),
                oninput: move |evt| on_clipboard_paste.call(evt.value()),
            }
            textarea {
                id: PAGE_STATUS_BRIDGE_ID,
                class: "markdown-editor-bridge",
                oninput: move |evt| on_page_status_change.call(evt.value()),
            }
            textarea {
                id: SELECTION_STATUS_BRIDGE_ID,
                class: "markdown-editor-bridge",
                oninput: move |evt| on_selection_status_change.call(evt.value()),
            }
            main { class: "editor-surface markdown-mode",
                div {
                    id: MARKDOWN_WORKSPACE_ID,
                    class: markdown_layout_class,
                    section { class: "markdown-editor-pane",
                        div { class: "markdown-editor-stack",
                            div {
                                id: MARKDOWN_EDITOR_HOST_ID,
                                key: document_revision().to_string(),
                                class: "markdown-code-editor",
                                onmounted: move |_| {
                                    mount_markdown_editor(
                                        document.read().markdown.clone(),
                                        document_revision(),
                                        editor_error,
                                        source_loading,
                                    )
                                },
                            }
                            if let Some(message) = editor_error() {
                                div { class: "markdown-editor-fallback",
                                    strong { "Markdown 编辑器加载失败" }
                                    p { "{message}" }
                                    p {
                                        "请检查 editor.bundle.js 是否为最新版本，然后重启应用。"
                                    }
                                }
                            }
                        }
                    }
                    if markdown_preview_open {
                        div {
                            id: MARKDOWN_SPLITTER_ID,
                            class: "markdown-split-line",
                            role: "separator",
                            aria_orientation: "vertical",
                            aria_label: "调整 Markdown 编辑区与预览区宽度",
                            aria_valuemin: 15,
                            aria_valuemax: 85,
                            aria_valuenow: 50,
                            title: "拖动调整双栏比例，双击恢复均分",
                            onmounted: move |_| mount_markdown_splitter(),
                        }
                        section {
                            id: MARKDOWN_PREVIEW_PANE_ID,
                            class: "markdown-preview-pane",
                            if preview_html.read().is_none() {
                                div { class: "editor-preview-status", role: "status", "正在生成预览…" }
                            }
                            div {
                                id: MARKDOWN_PREVIEW_ID,
                                class: "markdown-rendered-html",
                            }
                            div {
                                id: MARKDOWN_PREVIEW_STAGING_ID,
                                class: "markdown-rendered-html markdown-preview-staging",
                                aria_hidden: "true",
                                dangerous_inner_html: "{rendered_html.clone()}",
                            }
                        }
                    }
                }
            }
        };
    }

    let (page_style, seamless, ruler_width_mm, effective_left_mm, effective_right_mm) =
        if let Some(size) = paper_size {
            let width_mm = size.width.round() as u16;
            let maximum_margin_total = width_mm.saturating_sub(MIN_PAGE_CONTENT_WIDTH_MM);
            let left_mm = (margins.left_mm.round() as u16).min(maximum_margin_total);
            let right_mm =
                (margins.right_mm.round() as u16).min(maximum_margin_total.saturating_sub(left_mm));
            let mut effective_margins = margins.clone();
            effective_margins.left_mm = left_mm as f32;
            effective_margins.right_mm = right_mm as f32;
            let style = format!(
            "--page-width: {:.3}mm; --page-height: {:.3}mm; --page-padding-left: {:.3}mm; --page-padding-right: {:.3}mm; --page-padding-top: {:.3}mm; --page-padding-bottom: {:.3}mm;",
            size.width,
            size.height,
            effective_margins.left_mm,
            effective_margins.right_mm,
            effective_margins.top_mm,
            effective_margins.bottom_mm,
        );

            (style, false, Some(width_mm), left_mm, right_mm)
        } else {
            let style = "--page-width: min(1120px, 94vw); --page-height: auto; --page-padding-left: 88px; --page-padding-right: 88px; --page-padding-top: 72px; --page-padding-bottom: 72px;".to_string();
            (
                style,
                true,
                None,
                margins.left_mm.round() as u16,
                margins.right_mm.round() as u16,
            )
        };

    rsx! {
        LoadingDialog {
            active: rich_loading,
            title: "正在准备文档",
            description: "正在解析内容并准备编辑视图…",
            immediate: true,
        }
        textarea {
            id: MARKDOWN_DOCUMENT_BRIDGE_ID,
            class: "markdown-editor-bridge",
            oninput: move |evt| on_markdown_change.call(evt.value()),
        }
        textarea {
            id: CLIPBOARD_PASTE_BRIDGE_ID,
            class: "markdown-editor-bridge",
            "data-native-clipboard": cfg!(feature = "desktop"),
            oninput: move |evt| on_clipboard_paste.call(evt.value()),
        }
        textarea {
            id: PAGE_STATUS_BRIDGE_ID,
            class: "markdown-editor-bridge",
            oninput: move |evt| on_page_status_change.call(evt.value()),
        }
        textarea {
            id: SELECTION_STATUS_BRIDGE_ID,
            class: "markdown-editor-bridge",
            oninput: move |evt| on_selection_status_change.call(evt.value()),
        }
        main { class: "editor-surface",
            if show_ruler && ruler_width_mm.is_some() {
                div { class: "page-ruler-sticky",
                    div { class: "page-ruler", style: page_style.clone(),
                        div { class: "ruler-track",
                            for millimeter in (0..=ruler_width_mm.unwrap()).step_by(RULER_MINOR_STEP_MM as usize) {
                                span {
                                    class: if millimeter % RULER_MAJOR_STEP_MM == 0 { "ruler-tick major" } else if millimeter % RULER_MID_STEP_MM == 0 { "ruler-tick mid" } else { "ruler-tick minor" },
                                    style: format!(
                                        "left: {:.6}%;",
                                        ruler_position_percent(millimeter, ruler_width_mm.unwrap()),
                                    ),
                                }
                            }
                            for millimeter in (0..=ruler_width_mm.unwrap()).step_by(RULER_MAJOR_STEP_MM as usize) {
                                span {
                                    class: if millimeter == 0 { "ruler-mark origin" } else if millimeter == ruler_width_mm.unwrap() { "ruler-mark endpoint" } else { "ruler-mark" },
                                    style: format!(
                                        "left: {:.6}%;",
                                        ruler_position_percent(millimeter, ruler_width_mm.unwrap()),
                                    ),
                                    "{millimeter}"
                                }
                            }
                            input {
                                class: "ruler-slider left",
                                title: format!("左页边距：{} mm", effective_left_mm),
                                aria_label: "左页边距（毫米）",
                                r#type: "range",
                                min: 0,
                                max: ruler_width_mm.unwrap(),
                                step: 1,
                                value: effective_left_mm,
                                oninput: move |evt| {
                                    if let Ok(next) = evt.value().parse::<u16>() {
                                        let maximum = ruler_width_mm
                                            .unwrap()
                                            .saturating_sub(effective_right_mm + MIN_PAGE_CONTENT_WIDTH_MM);
                                        on_left_margin_change.call(next.min(maximum) as f32);
                                    }
                                },
                            }
                            input {
                                class: "ruler-slider right",
                                title: format!("右页边距：{} mm", effective_right_mm),
                                aria_label: "右页边距（毫米）",
                                r#type: "range",
                                min: 0,
                                max: ruler_width_mm.unwrap(),
                                step: 1,
                                value: ruler_width_mm.unwrap().saturating_sub(effective_right_mm),
                                oninput: move |evt| {
                                    if let Ok(marker_position) = evt.value().parse::<u16>() {
                                        let minimum = effective_left_mm + MIN_PAGE_CONTENT_WIDTH_MM;
                                        let position = marker_position.max(minimum).min(ruler_width_mm.unwrap());
                                        on_right_margin_change.call((ruler_width_mm.unwrap() - position) as f32);
                                    }
                                },
                            }
                        }
                    }
                }
            }

            ProseMirrorSurface {
                default_note_kind,
                document,
                resources,
                document_revision,
                editor_revision,
                page_style,
                seamless,
                loading: rich_loading,
            }
        }
    }
}
