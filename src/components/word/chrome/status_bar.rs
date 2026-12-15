use super::views::{EditorView, StatusViews};
use dioxus::prelude::*;

#[component]
pub fn StatusBar(
    mut zoom: Signal<u16>,
    mut fit_width: Signal<bool>,
    view: EditorView,
    seamless: bool,
    status_hint: String,
    word_count: usize,
    selection_active: bool,
    selected_word_count: Option<usize>,
    current_page: usize,
    total_pages: usize,
    on_view: EventHandler<EditorView>,
) -> Element {
    let rich = view == EditorView::Rich;
    use_effect(use_reactive!(|(rich)| {
        let enabled = fit_width() && rich;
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
                span { class: "status-state", tabindex: 0, role: "status", title: status_hint.clone(), "{status_hint}" }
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
                if rich && !seamless {
                    span { class: "status-dot", "•" }
                    span { class: "status-count status-page-count", "第 {current_page} 页 / 共 {total_pages} 页" }
                }
            }
            div { class: "status-right",
                StatusViews { view, on_view }
                if rich {
                    button {
                        class: if fit_width() && !seamless { "status-view status-fit-width active" } else { "status-view status-fit-width" },
                        r#type: "button", aria_label: "适应页宽", aria_pressed: fit_width() && !seamless,
                        title: "自动缩放以适应编辑区宽度；手动缩放后关闭。无缝模式随宽度自动换行",
                        disabled: seamless,
                        onmousedown: move |event| event.prevent_default(),
                        onclick: move |_| fit_width.set(!fit_width()),
                        "适宽"
                    }
                    button {
                        class: "status-view", r#type: "button",
                        aria_label: "缩小", disabled: zoom() <= 25,
                        onmousedown: move |event| event.prevent_default(),
                        onclick: move |_| {
                            fit_width.set(false);
                            zoom.with_mut(|value| *value = value.saturating_sub(10).max(25));
                        },
                        "−"
                    }
                    input {
                        class: "zoom-slider", r#type: "range",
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
                        aria_label: "放大", disabled: zoom() >= 200,
                        onmousedown: move |event| event.prevent_default(),
                        onclick: move |_| {
                            fit_width.set(false);
                            zoom.with_mut(|value| *value = (*value + 10).min(200));
                        },
                        "+"
                    }
                    button {
                        class: "status-view zoom-text", r#type: "button",
                        title: "恢复 100%", aria_label: "恢复百分之百缩放",
                        onmousedown: move |event| event.prevent_default(),
                        onclick: move |_| { fit_width.set(false); zoom.set(100); },
                        "{zoom}%"
                    }
                }
            }
        }
    }
}
