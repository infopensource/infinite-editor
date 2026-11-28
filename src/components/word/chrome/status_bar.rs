use crate::engine::EditorMode;
use dioxus::prelude::*;

#[component]
pub fn StatusBar(
    mut zoom: Signal<u16>,
    mut fit_width: Signal<bool>,
    editor_mode: EditorMode,
    markdown_preview_open: bool,
    status_hint: String,
    current_file: Option<String>,
    word_count: usize,
    selection_active: bool,
    selected_word_count: Option<usize>,
    current_page: usize,
    total_pages: usize,
    on_markdown_click: EventHandler<()>,
    on_wysiwyg_click: EventHandler<()>,
) -> Element {
    use_effect(use_reactive!(|(editor_mode)| {
        let enabled = fit_width() && editor_mode == EditorMode::Wysiwyg;
        let _ = document::eval(&format!(
            "window.dispatchEvent(new CustomEvent('infinite-editor-fit-width', {{ detail: {enabled} }}));"
        ));
    }));
    // Keep zoom subscriptions here: changing magnification must not rerender
    // the workspace and clone the document or rebuild preview content.
    use_effect(move || {
        let scale = f64::from(zoom()) / 100.0;
        let _ = document::eval(&format!(
            r#"
            const shell = document.querySelector('.word-shell');
            if (shell) shell.style.setProperty('--editor-zoom', '{scale}');
            // Coalesce rapid slider input and refresh viewport-only overlays.
            cancelAnimationFrame(window.__infiniteZoomFrame);
            window.__infiniteZoomFrame = requestAnimationFrame(() => {{
                window.dispatchEvent(new Event('infinite-editor-zoom'));
            }});
        "#
        ));
    });
    let markdown_btn_class = if editor_mode == EditorMode::MarkdownSource {
        "status-view active"
    } else {
        "status-view"
    };

    let wysiwyg_btn_class = if editor_mode == EditorMode::Wysiwyg {
        "status-view active"
    } else {
        "status-view"
    };

    let markdown_label = if editor_mode == EditorMode::MarkdownSource {
        if markdown_preview_open {
            "Markdown：双栏"
        } else {
            "Markdown：沉浸"
        }
    } else {
        EditorMode::MarkdownSource.label()
    };

    let file_label = current_file.unwrap_or_else(|| "未命名文档".to_string());

    rsx! {
        footer { class: "status-bar",
            input {
                class: "zoom-fit-bridge", r#type: "hidden",
                oninput: move |event| {
                    if let Ok(value) = event.value().parse::<u16>() {
                        zoom.set(value.clamp(25, 200));
                    }
                },
            }
            div { class: "status-left",
                span { class: "status-state", title: status_hint.clone(), "{status_hint}" }
                span { class: "status-dot", "•" }
                span { class: "status-file", title: file_label.clone(), "{file_label}" }
                span { class: "status-dot", "•" }
                if selection_active {
                    if let Some(selected_count) = selected_word_count {
                        span { class: "status-count", "字数：{selected_count}（已选）" }
                    } else {
                        span { class: "status-count", "字数：统计中（已选）" }
                    }
                } else {
                    span { class: "status-count", "字数：{word_count}" }
                }
                if editor_mode == EditorMode::Wysiwyg {
                    span { class: "status-dot", "•" }
                    span { class: "status-count status-page-count", "第 {current_page} 页 / 共 {total_pages} 页" }
                }
                span { class: "status-dot", "•" }
                span { class: "status-language", "中文(简体)" }
            }
            div { class: "status-right",
                button {
                    class: markdown_btn_class,
                    onclick: move |_| on_markdown_click.call(()),
                    "{markdown_label}"
                }
                button {
                    class: wysiwyg_btn_class,
                    onclick: move |_| on_wysiwyg_click.call(()),
                    "{EditorMode::Wysiwyg.label()}"
                }
                button {
                    class: if fit_width() { "status-view status-fit-width active" } else { "status-view status-fit-width" },
                    r#type: "button", aria_label: "适应页宽", aria_pressed: fit_width(),
                    title: "随窗口和侧栏宽度自动调整文档缩放",
                    disabled: editor_mode != EditorMode::Wysiwyg,
                    onmousedown: move |event| event.prevent_default(),
                    onclick: move |_| fit_width.set(!fit_width()),
                    "适宽"
                }
                button {
                    class: "status-view", r#type: "button",
                    aria_label: "缩小", disabled: editor_mode != EditorMode::Wysiwyg || zoom() <= 25,
                    onmousedown: move |event| event.prevent_default(),
                    onclick: move |_| {
                        fit_width.set(false);
                        zoom.with_mut(|value| *value = value.saturating_sub(10).max(25));
                    },
                    "−"
                }
                input {
                    class: "zoom-slider", r#type: "range",
                    disabled: editor_mode != EditorMode::Wysiwyg,
                    aria_label: "文档缩放比例", min: 25, max: 200, step: 1,
                    value: zoom(),
                    oninput: move |event| {
                        if let Ok(value) = event.value().parse::<u16>() {
                            fit_width.set(false);
                            zoom.set(value.clamp(25, 200));
                        }
                    },
                }
                button {
                    class: "status-view", r#type: "button",
                    aria_label: "放大", disabled: editor_mode != EditorMode::Wysiwyg || zoom() >= 200,
                    onmousedown: move |event| event.prevent_default(),
                    onclick: move |_| {
                        fit_width.set(false);
                        zoom.with_mut(|value| *value = (*value + 10).min(200));
                    },
                    "+"
                }
                button {
                    class: "status-view zoom-text", r#type: "button",
                    disabled: editor_mode != EditorMode::Wysiwyg,
                    title: "恢复 100%", aria_label: "恢复百分之百缩放",
                    onmousedown: move |event| event.prevent_default(),
                    onclick: move |_| { fit_width.set(false); zoom.set(100); },
                    if editor_mode == EditorMode::Wysiwyg { "{zoom}%" } else { "100%" }
                }
            }
        }
    }
}
