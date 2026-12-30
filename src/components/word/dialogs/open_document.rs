use dioxus::prelude::*;
use dioxus_primitives::dialog::{DialogContent, DialogRoot, DialogTitle};

#[component]
pub(crate) fn OpenDocumentDialog(
    visible: bool,
    path_input: String,
    browse_pending: bool,
    open_pending: bool,
    on_close: EventHandler<()>,
    on_path_input: EventHandler<String>,
    on_browse: EventHandler<()>,
    on_confirm: EventHandler<()>,
) -> Element {
    rsx! {
        DialogRoot {
            open: visible,
            on_open_change: move |open: bool| { if !open { on_close.call(()); } },
            class: "editor-progress-backdrop",
            DialogContent {
                class: "dialog-card open-document-dialog",
                header { class: "dialog-header",
                    DialogTitle { class: "open-document-title", "打开文档" }
                    p { role: "status", if open_pending { "正在读取文档，请稍候…" } else { "Markdown 打开为独立文档，.ipkg 打开包内正文和资源。每份文档使用一个标签页。" } }
                }
                div { class: "dialog-body",
                    label { class: "dialog-label", "文件路径" }
                    div { class: "dialog-path-row",
                        input {
                            class: "dialog-input",
                            r#type: "text",
                            value: path_input.clone(),
                            placeholder: "输入绝对路径或点击右侧浏览",
                            oninput: move |evt| on_path_input.call(evt.value()),
                        }
                        button {
                            class: "dialog-browse-btn",
                            disabled: browse_pending || open_pending,
                            onclick: move |_| on_browse.call(()),
                            if browse_pending { "浏览中" } else { "浏览" }
                        }
                    }
                    super::super::files::recent::RecentDocuments {}
                }
                footer { class: "dialog-footer",
                    button {
                        class: "dialog-btn ghost",
                        onclick: move |_| on_close.call(()),
                        "取消"
                    }
                    button {
                        class: "dialog-btn primary",
                        disabled: open_pending || browse_pending || path_input.trim().is_empty(),
                        onclick: move |_| on_confirm.call(()),
                        if open_pending { "正在打开…" } else { "打开" }
                    }
                }
            }
        }
    }
}
