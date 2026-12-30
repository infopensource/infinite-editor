use dioxus::prelude::*;

use super::super::files::explorer::SidebarPanel;
use super::font_controls::FontGroup;
use super::views::{ToolIcon, ViewButtons};
use super::{EditorView, RibbonTab};
use crate::document::NoteKind;
use crate::document::PaperMode;

#[derive(Clone, Default, PartialEq, serde::Deserialize)]
struct SelectionFormat {
    marks: Vec<String>,
    mixed: Vec<String>,
    style: String,
}

impl SelectionFormat {
    fn pressed(&self, command: &str) -> Option<&'static str> {
        if !command.starts_with("align_")
            && !matches!(
                command,
                "bold"
                    | "italic"
                    | "strike"
                    | "inline_code"
                    | "quote"
                    | "unordered_list"
                    | "ordered_list"
                    | "task_list"
                    | "code_block"
            )
        {
            return None;
        }
        Some(if self.mixed.iter().any(|mark| mark == command) {
            "mixed"
        } else if self.marks.iter().any(|mark| mark == command) {
            "true"
        } else {
            "false"
        })
    }
}

#[component]
pub fn RibbonPanel(
    split_ratio: Signal<u8>,
    active_tab: RibbonTab,
    view: EditorView,
    on_view: EventHandler<EditorView>,
    mut sidebar: Signal<Option<SidebarPanel>>,
    mut fit_width: Signal<bool>,
    on_paper_theme_change: EventHandler<crate::document::PaperTheme>,
    theme_library: Signal<Vec<crate::document::CustomPaperTheme>>,
    document_revision: Signal<u64>,
    on_custom_theme: EventHandler<crate::document::CustomPaperTheme>,
    show_ruler: bool,
    default_note_kind: Option<NoteKind>,
    global_note_kind: NoteKind,
    on_default_note_kind_change: EventHandler<Option<NoteKind>>,
    layout: crate::document::LayoutDocument,
    on_layout_preset: EventHandler<super::PaperPreset>,
    on_toggle_ruler: EventHandler<()>,
    on_reset_zoom: EventHandler<()>,
    on_editor_command: EventHandler<String>,
    on_clipboard_action: EventHandler<String>,
) -> Element {
    let mut format = use_context_provider(|| Signal::new(SelectionFormat::default()));
    let rich = view == EditorView::Rich;
    use_effect(use_reactive!(|(active_tab, view)| {
        let _ = (active_tab, view);
        let _ = document::eval("window.InfiniteShortcuts?.updateHints()");
    }));
    let paged = rich && layout.paper.mode != PaperMode::Seamless;
    use_effect(|| {
        let _ = document::eval(include_str!("../../../../web/toolbar_clipboard.js"));
    });

    rsx! {
        section { class: "ribbon-panel",
            class: if active_tab == RibbonTab::Table { "table-ribbon" },
            class: if matches!(active_tab, RibbonTab::View | RibbonTab::Layout) { "options-ribbon" },
            class: if active_tab == RibbonTab::Home { "home-ribbon" },
            input {
                id: "selection-format-bridge", r#type: "hidden",
                oninput: move |event| {
                    if let Ok(next) = serde_json::from_str(&event.value()) { format.set(next); }
                },
            }
            match active_tab {
                RibbonTab::File => rsx! {},
                RibbonTab::Theme => rsx! {
                    super::paper_themes::PaperThemes {
                        layout, on_select: on_paper_theme_change,
                        library: theme_library,
                        document_revision, on_custom_theme,
                        }
                },
                RibbonTab::Home => rsx! {
                    ClipboardGroup { on_action: on_clipboard_action }
                    CommandGroup {
                        title: "字符格式",
                        actions: vec![
                            ("加粗", "bold"),
                            ("斜体", "italic"),
                            ("删除线", "strike"),
                            ("行内代码", "inline_code"),
                        ],
                        on_action: on_editor_command,
                    }
                    FontGroup { on_action: on_editor_command }
                    CommandGroup {
                        title: "段落", rich,
                        actions: vec![
                            ("左对齐", "align_left"),
                            ("居中", "align_center"),
                            ("右对齐", "align_right"),
                            ("两端对齐", "align_justify"),
                            ("无序列表", "unordered_list"),
                            ("有序列表", "ordered_list"),
                            ("任务列表", "task_list"),
                            ("引用", "quote"),
                        ],
                        on_action: on_editor_command,
                    }
                    ParagraphStyle { on_action: on_editor_command }
                },
                RibbonTab::Insert => rsx! {
                    CommandGroup {
                        title: "链接与媒体",
                        actions: vec![("超链接", "link"), ("移除链接", "unlink"), ("图片", "image"), ("公式", "formula")],
                        on_action: on_editor_command,
                    }
                    TableInsertGroup { on_action: on_editor_command }
                    CommandGroup {
                        title: "论文与引注",
                        primary: vec![("脚注", "footnote"), ("尾注", "endnote")],
                        actions: vec![("作者", "authors"), ("摘要", "abstract")],
                        on_action: on_editor_command,
                    }
                    CommandGroup {
                        title: "内容块",
                        primary: vec![("代码块", "code_block")],
                        actions: vec![("分隔线", "horizontal_rule"), ("硬换行", "hard_break")],
                        on_action: on_editor_command,
                    }
                    CommandGroup {
                        title: "页面",
                        actions: vec![("分页符", "page_break"), ("页眉页脚", "page_furniture")],
                        on_action: on_editor_command,
                    }
                },
                RibbonTab::Table => rsx! {
                    TableEditingGroups { on_action: on_editor_command }
                },
                RibbonTab::View => rsx! {
                    div { class: "ribbon-group",
                        div { class: "view-options", ViewButtons { view, on_view } }
                        div { class: "group-title", "编辑视图" }
                    }
                    div { class: "ribbon-group",
                        div { class: "view-options",
                            for (panel, label, icon) in [(SidebarPanel::Outline, "文档大纲", "outline"), (SidebarPanel::Files, "资源管理器", "files")] {
                                button { class: "ribbon-tool", aria_pressed: sidebar() == Some(panel),
                                    onclick: move |_| sidebar.set(if sidebar() == Some(panel) { None } else { Some(panel) }),
                                    ToolIcon { icon } "{label}"
                                }
                            }
                        }
                        div { class: "group-title", "侧栏" }
                    }
                    if view == EditorView::Split {
                        super::views::SplitTools { ratio: split_ratio }
                    }
                    if rich {
                        div { class: "ribbon-group",
                            div { class: "view-options",
                                if paged {
                                    button { class: "ribbon-tool", aria_pressed: show_ruler,
                                        onclick: move |_| on_toggle_ruler.call(()), ToolIcon { icon: "ruler" } "标尺"
                                    }
                                    button { class: "ribbon-tool", aria_pressed: fit_width(),
                                        onclick: move |_| fit_width.set(!fit_width()), ToolIcon { icon: "fit" } "适应页宽"
                                    }
                                }
                                button { class: "ribbon-tool",
                                    onclick: move |_| on_reset_zoom.call(()), ToolIcon { icon: "zoom" } "恢复 100%"
                                }
                            }
                            div { class: "group-title", "页面显示" }
                        }
                    }
                },
                RibbonTab::Layout => rsx! {
                    super::paper_presets::QuickPaper { layout: layout.clone(), on_apply: on_layout_preset }
                    super::paper_presets::PaperPresets { layout, on_apply: on_layout_preset }
                    div { class: "ribbon-group",
                        label {
                            class: "note-default-control",
                            span { "默认注释类型" }
                            select {
                                id: "document-default-note-kind", class: "ribbon-select",
                                aria_label: "默认注释类型",
                                value: default_note_kind.map(NoteKind::as_str).unwrap_or("inherit"),
                                onchange: move |evt| on_default_note_kind_change.call(NoteKind::parse(&evt.value())),
                                option { value: "inherit", "默认 · {global_note_kind.label()}" }
                                option { value: "endnote", "尾注" }
                                option { value: "footnote", "脚注" }
                            }
                        }
                        div { class: "group-title", "注释" }
                    }
                },
            }
        }
    }
}

#[component]
fn RibbonPrimaryCommand(
    label: String,
    icon: Element,
    #[props(default)] dropdown: bool,
    onclick: EventHandler<MouseEvent>,
    #[props(extends = GlobalAttributes)] attributes: Vec<Attribute>,
) -> Element {
    rsx! {
        button {
            class: "ribbon-primary-command",
            r#type: "button",
            onmousedown: move |event| event.prevent_default(),
            onauxclick: move |event| event.prevent_default(),
            onclick: move |event| onclick.call(event),
            ..attributes,
            span { class: "ribbon-primary-icon", aria_hidden: "true", {icon} }
            span { class: "ribbon-primary-label",
                "{label}"
                if dropdown {
                    span { aria_hidden: "true", " ▾" }
                }
            }
        }
    }
}

#[component]
fn TableInsertGroup(on_action: EventHandler<String>) -> Element {
    rsx! {
        div { class: "ribbon-group table-insert-group", role: "group", aria_label: "插入表格",
            div { class: "group-main table-insert-main",
                RibbonPrimaryCommand {
                    label: "表格",
                    icon: command_icon("table"),
                    dropdown: true,
                    title: "展开网格插入表格", aria_haspopup: "dialog",
                    "data-table-picker": "true",
                    onclick: move |_| on_action.call("table_picker".into()),
                }
            }
            div { class: "group-title", "表格" }
        }
    }
}

#[component]
fn TableEditingGroups(on_action: EventHandler<String>) -> Element {
    rsx! {
        TableCommandGroup {
            title: "行与列",
            actions: vec![
                ("上方插入行", "row-before"),
                ("下方插入行", "row-after"),
                ("左侧插入列", "col-before"),
                ("右侧插入列", "col-after"),
            ],
            on_action,
        }
        TableCommandGroup {
            title: "单元格",
            actions: vec![
                ("合并单元格", "merge"),
                ("拆分单元格", "split"),
                ("选中整表", "select-all"),
                ("删除", "delete-menu"),
            ],
            on_action,
        }
        TableCommandGroup {
            title: "布局",
            actions: vec![
                ("表格尺寸…", "layout"),
                ("平均列宽", "distribute"),
                ("行前分页", "page-break"),
            ],
            on_action,
        }
        div { class: "ribbon-group", role: "group", aria_label: "对齐",
            div { class: "group-actions table-ribbon-alignments",
                div { class: "table-ribbon-align-buttons", role: "group", aria_label: "水平对齐",
                    for (label, side) in [("左对齐", "left"), ("居中", "center"), ("右对齐", "right"), ("两端对齐", "justify")] {
                        button {
                            class: "ribbon-small table-ribbon-icon", r#type: "button", disabled: true,
                            title: label, aria_label: label, aria_pressed: "false",
                            "data-table-ribbon-command": "table_edit:align:{side}",
                            onmousedown: move |event| event.prevent_default(),
                            onclick: move |_| on_action.call(format!("table_edit:align:{side}")),
                            {command_icon(&format!("align_{side}"))}
                        }
                    }
                }
                select {
                    class: "table-ribbon-select", aria_label: "垂直对齐",
                    disabled: true, "data-table-ribbon-field": "valign",
                    onchange: move |event| on_action.call(format!("table_edit:valign:{}", event.value())),
                    option { value: "", disabled: true, "垂直对齐" }
                    option { value: "top", "顶部对齐" }
                    option { value: "middle", "垂直居中" }
                    option { value: "bottom", "底部对齐" }
                }
            }
            div { class: "group-title", "对齐" }
        }
        div { class: "ribbon-group", role: "group", aria_label: "样式",
            div { class: "group-actions table-ribbon-styles",
                TableRibbonButton { label: "表头", action: "header", on_action }
                TableRibbonButton { label: "隔行底色", action: "banded", on_action }
                select {
                    class: "table-ribbon-select", aria_label: "表格边框",
                    disabled: true, "data-table-ribbon-field": "borders",
                    onchange: move |event| on_action.call(format!("table_edit:borders:{}", event.value())),
                    option { value: "all", "所有边框" }
                    option { value: "outer", "仅外边框" }
                    option { value: "none", "无边框" }
                }
                div { class: "table-ribbon-fill",
                    input {
                        r#type: "color", aria_label: "单元格底色", title: "单元格底色",
                        disabled: true, "data-table-ribbon-field": "fill",
                        onchange: move |event| on_action.call(format!("table_edit:fill:{}", event.value())),
                    }
                    TableRibbonButton { label: "清除底色", action: "fill:none", icon_only: true, on_action }
                }
            }
            div { class: "group-title", "样式" }
        }
    }
}

#[component]
fn TableCommandGroup(
    title: &'static str,
    actions: Vec<(&'static str, &'static str)>,
    on_action: EventHandler<String>,
) -> Element {
    rsx! {
        div { class: "ribbon-group", role: "group", aria_label: title,
            div { class: "group-actions table-ribbon-actions",
                for (label, action) in actions {
                    TableRibbonButton { label, action, on_action }
                }
            }
            div { class: "group-title", "{title}" }
        }
    }
}

#[component]
fn TableRibbonButton(
    label: &'static str,
    action: &'static str,
    #[props(default)] icon_only: bool,
    on_action: EventHandler<String>,
) -> Element {
    let toggle = matches!(action, "page-break" | "header" | "banded");
    let menu = action == "delete-menu";
    rsx! {
        button {
            class: if icon_only { "ribbon-small table-ribbon-icon" } else { "ribbon-small table-ribbon-action" },
            r#type: "button",
            disabled: true, title: label, aria_label: label,
            aria_pressed: toggle.then_some("false"),
            aria_haspopup: if menu { Some("menu") } else { (action == "layout").then_some("dialog") },
            aria_expanded: menu.then_some("false"),
            "data-table-ribbon-command": "table_edit:{action}",
            onmousedown: move |event| event.prevent_default(),
            onclick: move |_| on_action.call(format!("table_edit:{action}")),
            span { class: "table-ribbon-symbol", aria_hidden: "true", {table_action_icon(action)} }
            if !icon_only { "{label}" }
            if menu {
                span { class: "table-ribbon-caret", aria_hidden: "true", "▾" }
            }
        }
    }
}

fn table_action_icon(action: &str) -> Element {
    let path = match action {
        "row-before" => "M2.5 8h13v7h-13zM2.5 11.5h13M7 8v7M11 8v7M9 2v4M7 4h4",
        "row-after" => "M2.5 2h13v7h-13zM2.5 5.5h13M7 2v7M11 2v7M9 11v4M7 13h4",
        "col-before" => "M8 2.5h7v13H8zM11.5 2.5v13M8 7h7M8 11h7M2 9h4M4 7v4",
        "col-after" => "M2 2.5h7v13H2zM5.5 2.5v13M2 7h7M2 11h7M11 9h4M13 7v4",
        "merge" => "M2 3h14v12H2zM2 11h14M9 11v4M5 7h8m-6-2 2 2-2 2m4-4-2 2 2 2",
        "split" => "M2 3h14v12H2zM2 11h14M9 11v4M5 7h8m-6-2-2 2 2 2m4-4 2 2-2 2",
        "select-all" => "M3 3h12v12H3zM3 7h12M3 11h12M7 3v12M11 3v12",
        "delete-menu" => "M3 5h12m-7-3h2m-5 3v10h8V5M8 8v4m2-4v4",
        "layout" => "M2 5h14v8H2zM5 5v3m3-3v2m3-2v3m3-3v2",
        "distribute" => "M3 3v12m6-12v12m6-12v12M5 9h8m-6-2-2 2 2 2m4-4 2 2-2 2",
        "page-break" => "M4 6V2h10v4M4 12v4h10v-4M2 9h3m2 0h4m2 0h3",
        "header" => "M2 3h14v12H2zM2 7h14M2 11h14M7 7v8m4-8v8M5 5h8",
        "banded" => "M2 3h14v12H2zM2 7h14M2 11h14M5 9h8",
        _ => "m4 11 6-7 4 4-5 6H7zM9 14h7",
    };
    rsx! { svg { view_box: "0 0 18 18", fill: "none", stroke: "currentColor", stroke_width: "1.3", stroke_linecap: "round", stroke_linejoin: "round",
        path { d: path }
    } }
}

#[component]
fn ClipboardGroup(on_action: EventHandler<String>) -> Element {
    rsx! {
        div { class: "ribbon-group clipboard-group", role: "group", aria_label: "剪贴板",
            div { class: "clipboard-main",
                RibbonPrimaryCommand {
                    label: "粘贴",
                    title: "粘贴剪贴板内容",
                    "data-clipboard-action": "paste",
                    onclick: move |_| on_action.call("paste".into()),
                    icon: rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.7", stroke_linecap: "round", stroke_linejoin: "round",
                        path { d: "M8 4h2a2 2 0 0 1 4 0h2v3H8V4Z" }
                        path { d: "M7 6H5v15h14V6h-2M8 12h8M8 16h6" }
                    } },
                }
                div { class: "clipboard-secondary",
                    button { class: "clipboard-small", r#type: "button", title: "剪切选中文本", aria_label: "剪切",
                        onmousedown: move |event| event.prevent_default(),
                        onauxclick: move |event| event.prevent_default(),
                        "data-clipboard-action": "cut",
                        span { class: "clipboard-symbol", aria_hidden: "true",
                            svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round",
                                circle { cx: "6", cy: "6", r: "3" }
                                circle { cx: "6", cy: "18", r: "3" }
                                path { d: "M8 8l12 12M8 16L20 4" }
                            }
                        }
                        span { class: "command-label", "剪切" }
                    }
                    button { class: "clipboard-small", r#type: "button", title: "复制选中文本", aria_label: "复制",
                        onmousedown: move |event| event.prevent_default(),
                        onauxclick: move |event| event.prevent_default(),
                        "data-clipboard-action": "copy",
                        span { class: "clipboard-symbol", aria_hidden: "true",
                            svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round", stroke_linejoin: "round",
                                rect { x: "8", y: "8", width: "12", height: "12", rx: "2" }
                                path { d: "M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" }
                            }
                        }
                        span { class: "command-label", "复制" }
                    }
                }
            }
            div { class: "group-title", "剪贴板" }
        }
    }
}

#[component]
fn CommandGroup(
    #[props(default)] primary: Vec<(&'static str, &'static str)>,
    #[props(default)] rich: bool,
    title: String,
    actions: Vec<(&'static str, &'static str)>,
    on_action: EventHandler<String>,
) -> Element {
    let format = use_context::<Signal<SelectionFormat>>();
    rsx! {
        div { class: "ribbon-group", role: "group", aria_label: title.clone(),
            div { class: "group-main",
                for (label, command) in primary {
                    RibbonPrimaryCommand {
                        label, icon: command_icon(command),
                        aria_label: label, aria_haspopup: "dialog",
                        title: match command {
                            "footnote" => "插入或复用脚注",
                            "endnote" => "插入或复用尾注",
                            _ => "插入或编辑代码块",
                        },
                        onclick: move |_| on_action.call(command.into()),
                    }
                }
                div { class: if title == "段落" { "group-actions command-actions paragraph-actions" } else { "group-actions command-actions" },
                    for (label, command) in actions {
                        button {
                            class: "ribbon-small",
                            aria_label: label,
                            disabled: !rich && command.starts_with("align_"),
                            aria_pressed: format.read().pressed(command),
                            "data-shortcut-command": command,
                            "data-paragraph-alignment": command.strip_prefix("align_"),
                            "data-link-command": if command == "link" || command == "unlink" { Some(command) } else { None },
                            title: match command {
                                "link" => "添加或编辑超链接",
                                "unlink" => "移除超链接，保留文字",
                                _ if !rich && command.starts_with("align_") => "请在所见即所得视图中调整对齐方式",
                                _ => label,
                            },
                            r#type: "button",
                            onmousedown: move |event| {
                                // Keep the document selection without executing a command
                                // (and refocusing the editor) during a mouse press.
                                event.prevent_default();
                            },
                            onmouseup: move |event| {
                                if event.trigger_button() == Some(dioxus::html::input_data::MouseButton::Auxiliary) {
                                    event.prevent_default();
                                }
                            },
                            // Suppress auxiliary-click defaults on the command button,
                            // including native selection paste. Normal editor paste is unchanged.
                            onauxclick: move |event| event.prevent_default(),
                            onclick: move |event| {
                                // Native keyboard activation also generates a primary click.
                                if event.trigger_button() == Some(dioxus::html::input_data::MouseButton::Primary) {
                                    on_action.call(command.to_string());
                                }
                            },
                            span { class: "ribbon-command-icon", aria_hidden: "true",
                                {command_icon(command)}
                            }
                            span { class: "command-label", "{label}" }
                        }
                    }
                }
            }
            div { class: "group-title", "{title}" }
        }
    }
}

fn command_icon(command: &str) -> Element {
    match command {
        "align_left" | "align_center" | "align_right" | "align_justify" => {
            let lines = match command {
                "align_left" => "M3 5h18M3 9h12M3 13h18M3 17h12",
                "align_center" => "M3 5h18M6 9h12M3 13h18M6 17h12",
                "align_right" => "M3 5h18M9 9h12M3 13h18M9 17h12",
                _ => "M3 5h18M3 9h18M3 13h18M3 17h18",
            };
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", path { d: lines } } }
        }
        "unordered_list" => {
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8",
                path { d: "M8 5h13M8 12h13M8 19h13" }
                circle { cx: "3", cy: "5", r: "1" } circle { cx: "3", cy: "12", r: "1" } circle { cx: "3", cy: "19", r: "1" }
            } }
        }
        "ordered_list" => {
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8",
                path { d: "M9 5h12M9 12h12M9 19h12M3 5h2v3M3 12h2l-2 3h2M3 19h2l-2 3h2" }
            } }
        }
        "link" => {
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round",
                path { d: "M10 13a5 5 0 0 0 7 .4l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7-.4l-3 3a5 5 0 0 0 7 7l1.7-1.7" }
            } }
        }
        "unlink" => {
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round",
                path { d: "m3 3 18 18M8 8l-4 4a5 5 0 0 0 7 7l2-2M16 16l4-4a5 5 0 0 0-7-7l-2 2M9 15l6-6" }
            } }
        }
        "image" => {
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round",
                rect { x: "3", y: "4", width: "18", height: "16", rx: "2" }
                circle { cx: "8", cy: "9", r: "1.5" }
                path { d: "m4 18 6-6 4 4 2-2 4 4" }
            } }
        }
        "table" => {
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8",
                rect { x: "3", y: "4", width: "18", height: "16", rx: "1" }
                path { d: "M3 9h18M9 9v11M15 9v11" }
            } }
        }
        _ => {
            let path = match command {
                "bold" => "M6 4h7a4 4 0 0 1 0 8H6zM6 12h8a4 4 0 0 1 0 8H6z",
                "italic" => "M10 4h9M5 20h9M15 4 9 20",
                "strike" => "M18 7c-1-5-12-5-12 0 0 3 4 4 6 5M4 12h16M18 15c1 6-11 7-12 2",
                "inline_code" => "m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16",
                "task_list" => "M20 12v8H4V4h12M8 11l4 4L21 5",
                "quote" => "M4 7h6v6l-4 5m-2-5h6M14 7h6v6l-4 5m-2-5h6",
                "endnote" => "M3 4h18M3 8h18M3 12h18M3 17h5M3 21h5M12 17h9M12 21h9",
                "footnote" => "M3 9h7M6.5 9v11M3 20h7M15 3h-2v10h2M20 3h2v10h-2M16 6l1.5-1v6",
                "code_block" => "M9 4H6v5l-3 3 3 3v5h3M15 4h3v5l3 3-3 3v5h-3",
                "horizontal_rule" => "M3 12h18",
                "hard_break" => "M20 5v10H4m5-5-5 5 5 5",
                "abstract" => "M5 3h14v18H5zM8 8h8M8 12h8M8 16h5",
                "authors" => "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0M4 21a8 7 0 0 1 16 0",
                "page_break" => "M5 8V3h14v5M5 16v5h14v-5M2 12h4m4 0h4m4 0h4",
                "page_furniture" => "M5 3h14v18H5zM5 7h14M5 17h14",
                "formula" => "M19 7V4H5l8 8-8 8h14v-3",
                _ => return rsx! {},
            };
            rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor",
                stroke_width: "1.8", stroke_linejoin: "round", stroke_linecap: "round", path { d: path }
            } }
        }
    }
}

#[component]
fn ParagraphStyle(on_action: EventHandler<String>) -> Element {
    let format = use_context::<Signal<SelectionFormat>>();
    rsx! {
        div { class: "ribbon-group",
            div { class: "view-options",
                select { class: "paragraph-style", aria_label: "段落样式", value: format.read().style.clone(),
                    onchange: move |event| on_action.call(event.value()),
                    option { value: "", disabled: true, "段落样式" }
                    option { value: "paragraph", "正文" }
                    for level in 1..=6 {
                        option { value: "heading{level}", "标题 {level}" }
                    }
                }
            }
            div { class: "group-title", "样式" }
        }
    }
}
