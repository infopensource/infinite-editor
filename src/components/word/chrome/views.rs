use crate::engine::EditorMode;
use dioxus::prelude::*;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum EditorView {
    Rich,
    Source,
    Split,
}

impl EditorView {
    pub fn current(mode: EditorMode, preview: bool) -> Self {
        match mode {
            EditorMode::Wysiwyg => Self::Rich,
            EditorMode::MarkdownSource if preview => Self::Split,
            EditorMode::MarkdownSource => Self::Source,
        }
    }
}

#[component]
pub(super) fn StatusViews(view: EditorView, on_view: EventHandler<EditorView>) -> Element {
    let rich = view == EditorView::Rich;
    let (label, title, target) = match view {
        EditorView::Rich => (
            EditorMode::MarkdownSource.label(),
            "编辑 Markdown 并预览",
            EditorView::Split,
        ),
        EditorView::Split => ("Markdown：双栏", "点击隐藏预览", EditorView::Source),
        EditorView::Source => ("Markdown：沉浸", "点击显示预览", EditorView::Split),
    };
    rsx! {
        button { class: if rich { "status-view" } else { "status-view active" },
            title, aria_pressed: !rich, onmousedown: move |event| event.prevent_default(),
            onclick: move |_| on_view.call(target), "{label}"
        }
        button { class: if rich { "status-view active" } else { "status-view" },
            aria_pressed: rich, onmousedown: move |event| event.prevent_default(),
            onclick: move |_| on_view.call(EditorView::Rich), "所见即所得"
        }
    }
}

#[component]
pub(super) fn ViewButtons(view: EditorView, on_view: EventHandler<EditorView>) -> Element {
    rsx! {
        for (choice, label, icon) in [
            (EditorView::Rich, EditorMode::Wysiwyg.label(), "page"),
            (EditorView::Source, "源码", "source"),
            (EditorView::Split, "双栏预览", "split"),
        ] {
            button { class: "ribbon-tool", aria_pressed: view == choice,
                onmousedown: move |event| event.prevent_default(),
                onclick: move |_| on_view.call(choice),
                ToolIcon { icon }
                "{label}"
            }
        }
    }
}

#[component]
pub(super) fn SplitTools(mut ratio: Signal<u8>) -> Element {
    rsx! {
        div { class: "ribbon-group",
            div { class: "view-options",
                for (width, label) in [(65u8, "源码优先"), (50, "均分"), (35, "预览优先")] {
                    button { class: "ribbon-tool", aria_pressed: ratio() == width,
                        onclick: move |_| ratio.set(width),
                        svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor",
                            stroke_width: "1.4", "aria-hidden": "true",
                            rect { x: 2, y: 4, width: 20, height: 16, rx: 1.5 }
                            rect { x: if width == 35 { "10" } else { "2" }, y: 4,
                                width: if width == 50 { "20" } else { "12" }, height: 16,
                                fill: "currentColor", opacity: "0.15", stroke: "none" }
                            path { d: format!("M{} 4v16", 2 + width / 5) }
                        }
                        "{label}"
                    }
                }
            }
            div { class: "group-title", "双栏比例" }
        }
    }
}

#[component]
pub(super) fn ToolIcon(icon: &'static str) -> Element {
    let path = match icon {
        "page" => "M6 2.5h12v19H6z M9 7h6 M9 11h6 M9 15h4",
        "source" => "M3 4h18v16H3z M9 9l-3 3 3 3 M15 9l3 3-3 3 M13 8l-2 8",
        "split" => "M2 4h20v16H2z M12 4v16 M5 9h4 M5 12h3 M15 9h4 M15 12h4 M15 15h3",
        "outline" => "M4 5h16 M7 10h13 M7 15h13 M4 20h16 M3 10h.5 M3 15h.5",
        "files" => "M3 6v13h18V7h-9l-2-3H3z M3 10h18",
        "ruler" => "M2 8h20v8H2z M6 8v4 M9 8v2 M12 8v4 M15 8v2 M18 8v4",
        "fit" => "M3 4v16 M21 4v16 M6 12h12 M9 9l-3 3 3 3 M15 9l3 3-3 3",
        "zoom" => "M16 10a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0 M14.5 14.5L21 21 M8.5 8l1.5-1v6",
        "settings" => {
            "M4 2.5h14v9 M4 2.5v19h7 M7 6h8 M7 10h5 M14 17h8 M18 13v8 M15 14l6 6 M21 14l-6 6"
        }
        "library" => "M3 4h4v16H3z M9 4h4v16H9z M15 5l4-1 3 15-4 1z",
        "import" => "M12 3v12 M7 10l5 5 5-5 M4 15v5h16v-5",
        "custom" => "M5 9V3h6 M14 3h5v5 M19 12v9h-6 M10 21H5v-8 M8 16l8-8 M12 8h4v4 M8 12v4h4",
        "flow" => "M4 4h16 M4 8h16 M4 12h10 M4 16h10 M4 20h10 M19 12v8 M16 17l3 3 3-3",
        "A5" => "M6.5 5h11v15h-11z M9 9h6 M9 12h6 M9 15h4",
        _ => unreachable!(),
    };
    rsx! {
        svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.45",
            stroke_linejoin: "round", stroke_linecap: "round", "aria-hidden": "true",
            path { d: path }
        }
    }
}
