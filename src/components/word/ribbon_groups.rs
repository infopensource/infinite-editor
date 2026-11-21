use dioxus::prelude::*;

use super::{PaperMode, RibbonTab};
use crate::document::NoteKind;
use crate::config::{parse_custom_paper_mm, MAX_CUSTOM_PAPER_MM, MIN_CUSTOM_PAPER_MM};

#[component]
pub fn RibbonPanel(
    active_tab: RibbonTab,
    paper_mode: PaperMode,
    custom_width_mm: u16,
    custom_height_mm: u16,
    show_ruler: bool,
    default_note_kind: Option<NoteKind>,
    global_note_kind: NoteKind,
    on_default_note_kind_change: EventHandler<Option<NoteKind>>,
    on_paper_mode_change: EventHandler<PaperMode>,
    on_custom_width_change: EventHandler<u16>,
    on_custom_height_change: EventHandler<u16>,
    on_toggle_ruler: EventHandler<()>,
    on_reset_zoom: EventHandler<()>,
    on_editor_command: EventHandler<String>,
    on_clipboard_action: EventHandler<String>,
) -> Element {
    let mut width_draft = use_signal(|| custom_width_mm.to_string());
    let mut height_draft = use_signal(|| custom_height_mm.to_string());
    use_effect(|| { let _ = document::eval(include_str!("../../../web/toolbar_clipboard.js")); });

    rsx! {
        section { class: if active_tab == RibbonTab::Table { "ribbon-panel table-ribbon" } else { "ribbon-panel" },
            match active_tab {
                RibbonTab::File => rsx! {},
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
                    CommandGroup {
                        title: "链接",
                        actions: vec![("超链接", "link"), ("移除链接", "unlink")],
                        on_action: on_editor_command,
                    }
                    CommandGroup {
                        title: "段落",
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
                    CommandGroup {
                        title: "样式",
                        actions: vec![
                            ("标题 1", "heading1"),
                            ("标题 2", "heading2"),
                            ("标题 3", "heading3"),
                            ("标题 4", "heading4"),
                            ("标题 5", "heading5"),
                            ("标题 6", "heading6"),
                            ("正文", "paragraph"),
                        ],
                        on_action: on_editor_command,
                    }
                },
                RibbonTab::Insert => rsx! {
                    CommandGroup {
                        title: "链接与媒体",
                        actions: vec![("超链接", "link"), ("移除链接", "unlink"), ("图片", "image")],
                        on_action: on_editor_command,
                    }
                    TableInsertGroup { on_action: on_editor_command }
                    CommandGroup {
                        title: "Markdown 结构",
                        actions: vec![("代码块", "code_block"), ("分隔线", "horizontal_rule"), ("硬换行", "hard_break")],
                        on_action: on_editor_command,
                    }
                    CommandGroup {
                        title: "页面",
                        actions: vec![("分页符", "page_break"), ("页眉页脚", "page_furniture")],
                        on_action: on_editor_command,
                    }
                },
                RibbonTab::Table => rsx! {
                    TableInsertGroup { on_action: on_editor_command }
                    TableEditingGroups { on_action: on_editor_command }
                },
                RibbonTab::View => rsx! {
                    Group {
                        title: "视图",
                        large_action: "阅读",
                        actions: vec!["页面视图", "大纲", "草稿"],
                    }
                    div { class: "ribbon-group",
                        div { class: "group-main",
                            button {
                                class: if show_ruler { "ribbon-large active" } else { "ribbon-large" },
                                onclick: move |_| on_toggle_ruler.call(()),
                                if show_ruler { "隐藏标尺" } else { "显示标尺" }
                            }
                            div { class: "group-actions",
                                button { class: "ribbon-small", "网格线" }
                                button { class: "ribbon-small", "导航窗格" }
                            }
                        }
                        div { class: "group-title", "显示" }
                    }
                    div { class: "ribbon-group",
                        button {
                            class: "ribbon-large", r#type: "button",
                            onclick: move |_| on_reset_zoom.call(()),
                            "100%"
                        }
                        div { class: "group-title", "缩放" }
                    }
                },
                RibbonTab::Layout => rsx! {
                    div { class: "ribbon-group paper-layout-group",
                        div { class: "group-main paper-layout-main",
                            div { class: "paper-mode-actions",
                                for mode in [PaperMode::A4, PaperMode::A5, PaperMode::Custom, PaperMode::Seamless] {
                                    button {
                                        class: if paper_mode == mode { "ribbon-small active" } else { "ribbon-small" },
                                        onclick: move |_| on_paper_mode_change.call(mode),
                                        "{mode.label()}"
                                    }
                                }
                            }
                            div { class: "paper-custom-size",
                                label { class: "paper-size-label", "宽(mm)" }
                                input {
                                    class: "paper-size-input",
                                    r#type: "number",
                                    min: MIN_CUSTOM_PAPER_MM,
                                    max: MAX_CUSTOM_PAPER_MM,
                                    value: width_draft,
                                    disabled: paper_mode != PaperMode::Custom,
                                    oninput: move |evt| width_draft.set(evt.value()),
                                    onchange: move |evt| {
                                        let width = parse_custom_paper_mm(&evt.value());
                                        width_draft.set(width.to_string());
                                        on_custom_width_change.call(width);
                                    },
                                }
                                label { class: "paper-size-label", "高(mm)" }
                                input {
                                    class: "paper-size-input",
                                    r#type: "number",
                                    min: MIN_CUSTOM_PAPER_MM,
                                    max: MAX_CUSTOM_PAPER_MM,
                                    value: height_draft,
                                    disabled: paper_mode != PaperMode::Custom,
                                    oninput: move |evt| height_draft.set(evt.value()),
                                    onchange: move |evt| {
                                        let height = parse_custom_paper_mm(&evt.value());
                                        height_draft.set(height.to_string());
                                        on_custom_height_change.call(height);
                                    },
                                }
                            }
                        }
                        div { class: "group-title", "纸张与分页" }
                    }
                    div { class: "ribbon-group",
                        label {
                            class: "note-default-control",
                            "默认注释类型"
                            select {
                                id: "document-default-note-kind",
                                aria_label: "默认注释类型",
                                value: default_note_kind.map(NoteKind::as_str).unwrap_or("inherit"),
                                onchange: move |evt| on_default_note_kind_change.call(NoteKind::parse(&evt.value())),
                                option { value: "inherit", "跟随全局（{global_note_kind.label()}）" }
                                option { value: "endnote", "尾注（保持原位）" }
                                option { value: "footnote", "脚注（分页时放在页底）" }
                            }
                        }
                        div { class: "group-title", "注释" }
                    }
                },
                _ => rsx! {
                    Group {
                        title: "功能区",
                        large_action: active_tab.label().to_string(),
                        actions: vec!["常用操作", "布局选项", "更多设置"],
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
                    button { class: "clipboard-small", r#type: "button", title: "剪切选中文本",
                        onmousedown: move |event| event.prevent_default(),
                        onauxclick: move |event| event.prevent_default(),
                        "data-clipboard-action": "cut",
                        span { class: "clipboard-symbol", aria_hidden: "true", "✂" }
                        "剪切"
                    }
                    button { class: "clipboard-small", r#type: "button", title: "复制选中文本",
                        onmousedown: move |event| event.prevent_default(),
                        onauxclick: move |event| event.prevent_default(),
                        "data-clipboard-action": "copy",
                        span { class: "clipboard-symbol", aria_hidden: "true",
                            svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round", stroke_linejoin: "round",
                                rect { x: "8", y: "8", width: "12", height: "12", rx: "2" }
                                path { d: "M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" }
                            }
                        }
                        "复制"
                    }
                }
            }
            div { class: "group-title", "剪贴板" }
        }
    }
}

#[component]
fn CommandGroup(
    title: String,
    actions: Vec<(&'static str, &'static str)>,
    on_action: EventHandler<String>,
) -> Element {
    rsx! {
        div { class: "ribbon-group",
            div { class: "group-main",
                div { class: if title == "段落" || title == "样式" { "group-actions command-actions paragraph-actions" } else if title == "链接" { "group-actions command-actions link-actions" } else { "group-actions command-actions" },
                    for (label, command) in actions {
                        button {
                            class: "ribbon-small",
                            "data-paragraph-alignment": command.strip_prefix("align_"),
                            "data-link-command": if command == "link" || command == "unlink" { Some(command) } else { None },
                            title: match command {
                                "link" => "添加或编辑超链接 (Ctrl/⌘ + K)",
                                "unlink" => "移除超链接，保留文字 (Ctrl/⌘ + Shift + K)",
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
                            "{label}"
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
        "unordered_list" => rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8",
            path { d: "M8 5h13M8 12h13M8 19h13" }
            circle { cx: "3", cy: "5", r: "1" } circle { cx: "3", cy: "12", r: "1" } circle { cx: "3", cy: "19", r: "1" }
        } },
        "ordered_list" => rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8",
            path { d: "M9 5h12M9 12h12M9 19h12M3 5h2v3M3 12h2l-2 3h2M3 19h2l-2 3h2" }
        } },
        "link" => rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round",
            path { d: "M10 13a5 5 0 0 0 7 .4l3-3a5 5 0 0 0-7-7l-1.7 1.7M14 11a5 5 0 0 0-7-.4l-3 3a5 5 0 0 0 7 7l1.7-1.7" }
        } },
        "unlink" => rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round",
            path { d: "m3 3 18 18M8 8l-4 4a5 5 0 0 0 7 7l2-2M16 16l4-4a5 5 0 0 0-7-7l-2 2M9 15l6-6" }
        } },
        "image" => rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8", stroke_linecap: "round",
            rect { x: "3", y: "4", width: "18", height: "16", rx: "2" }
            circle { cx: "8", cy: "9", r: "1.5" }
            path { d: "m4 18 6-6 4 4 2-2 4 4" }
        } },
        "table" => rsx! { svg { view_box: "0 0 24 24", fill: "none", stroke: "currentColor", stroke_width: "1.8",
            rect { x: "3", y: "4", width: "18", height: "16", rx: "1" }
            path { d: "M3 9h18M9 9v11M15 9v11" }
        } },
        _ => {
            let glyph = match command {
                "bold" => "B", "italic" => "I", "strike" => "S̶", "inline_code" => "</>",
                "task_list" => "☑", "quote" => "❞", "code_block" => "{ }",
                "horizontal_rule" => "―", "hard_break" => "↵",
                "heading1" => "H₁", "heading2" => "H₂", "heading3" => "H₃",
                "heading4" => "H₄", "heading5" => "H₅", "heading6" => "H₆", "paragraph" => "Aa",
                "page_break" => "▤", "page_furniture" => "▣", _ => "·",
            };
            rsx! { "{glyph}" }
        }
    }
}

#[component]
fn Group(title: String, large_action: String, actions: Vec<&'static str>) -> Element {
    rsx! {
        div { class: "ribbon-group",
            div { class: "group-main",
                button { class: "ribbon-large", "{large_action}" }
                div { class: "group-actions",
                    for action in actions {
                        button { class: "ribbon-small", "{action}" }
                    }
                }
            }
            div { class: "group-title", "{title}" }
        }
    }
}
