//! Shared save/discard/cancel confirmation for document operations.
use dioxus::prelude::*;
use dioxus_primitives::dialog::{DialogContent, DialogRoot, DialogTitle};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum UnsavedAction {
    New,
    Open,
    Import,
    Close,
}

impl UnsavedAction {
    fn description(self) -> &'static str {
        match self {
            Self::New => "新建文档前，可以保存当前文档中的修改。",
            Self::Open => "打开文件前，可以保存当前文档中的修改。",
            Self::Import => "导入文件前，可以保存当前文档中的修改。",
            Self::Close => "退出前，可以保存当前文档中的修改。",
        }
    }

    fn save_label(self) -> &'static str {
        match self {
            Self::New => "保存并新建",
            Self::Open => "保存并打开",
            Self::Import => "保存并导入",
            Self::Close => "保存并退出",
        }
    }
}

#[component]
pub(crate) fn UnsavedChangesDialog(
    visible: bool,
    saving: bool,
    status: String,
    action: UnsavedAction,
    on_cancel: EventHandler<()>,
    on_discard: EventHandler<()>,
    on_save: EventHandler<()>,
) -> Element {
    let closing = action == UnsavedAction::Close;
    let description = action.description();
    let save_label = action.save_label();
    rsx! {
        DialogRoot {
            open: visible,
            on_open_change: move |open: bool| { if !open && !saving { on_cancel.call(()); } },
            class: "editor-progress-backdrop",
            DialogContent {
                id: if closing { "close-document-dialog" } else { "new-document-dialog" },
                class: "dialog-card new-document-dialog",
                header { class: "dialog-header",
                    DialogTitle { class: "new-document-title", "保存对当前文档的更改吗？" }
                    p {
                        "{description}"
                    }
                }
                if !status.is_empty() {
                    p { class: "new-document-feedback", role: "status", "{status}" }
                }
                footer { class: "dialog-footer",
                    button { id: if closing { "close-discard" } else { "new-discard" }, class: "dialog-btn discard", disabled: saving, onclick: move |_| on_discard.call(()), "不保存" }
                    button { id: if closing { "close-cancel" } else { "new-cancel" }, class: "dialog-btn ghost", disabled: saving, onclick: move |_| on_cancel.call(()), "取消" }
                    button { id: if closing { "close-save" } else { "new-save" }, class: "dialog-btn primary", disabled: saving, onclick: move |_| on_save.call(()),
                        if saving { "正在保存…" }
                        else { "{save_label}" }
                    }
                }
            }
        }
    }
}
