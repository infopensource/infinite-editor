use super::super::platform::javascript::eval_reply;
use super::InsertKind;
use crate::document::NoteKind;
use dioxus::prelude::*;
use dioxus_primitives::dialog::{DialogContent, DialogRoot, DialogTitle};
use serde::Deserialize;

#[derive(Clone, PartialEq, Deserialize)]
struct ExistingNote {
    id: String,
    label: String,
    summary: String,
}

#[derive(Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
struct InsertContext {
    target: serde_json::Value,
    error: String,
    text: String,
    language: String,
    editing: bool,
    notes: Vec<ExistingNote>,
    next: usize,
}

#[component]
pub(super) fn TextInsertDialog(
    kind: InsertKind,
    revision: Signal<u64>,
    default_note_kind: NoteKind,
    on_close: EventHandler<()>,
) -> Element {
    let code = kind == InsertKind::CodeBlock;
    let initial_revision = use_hook(move || *revision.peek());
    let context = use_resource(move || async move {
        eval_reply::<InsertContext>(&format!(
            "return window.InfiniteMarkdownEditor.textInsertContext({initial_revision}, {code});"
        ))
        .await
    });
    let busy = use_signal(|| false);
    let result = context.read();
    let ready = match result.as_ref() {
        Some(Ok(ctx)) if ctx.error.is_empty() => Some(ctx),
        _ => None,
    };
    let title = if !code {
        "插入引注"
    } else if ready.is_some_and(|ctx| ctx.editing) {
        "编辑代码块"
    } else {
        "插入代码块"
    };
    rsx! {
        DialogRoot { open: true, class: "editor-progress-backdrop",
            on_open_change: move |open: bool| { if !open && !busy() { on_close.call(()); } },
            DialogContent { class: if code { "dialog-card insert-text-dialog code-dialog" } else { "dialog-card insert-text-dialog" },
                header { class: "dialog-header", DialogTitle { "{title}" } }
                if let Some(ctx) = ready {
                    InsertForm { ctx: ctx.clone(), code, default_note_kind, busy, on_close }
                } else {
                    div { class: "dialog-body",
                        match result.as_ref() {
                            None => rsx! { "正在读取选区…" },
                            Some(Ok(ctx)) => rsx! { span { role: "alert", "{ctx.error}" } },
                            Some(Err(_)) => rsx! { span { role: "alert", "无法读取选区，请返回正文后重试。" } },
                        }
                    }
                    footer { class: "dialog-footer",
                        button { class: "dialog-btn", onclick: move |_| on_close.call(()), "关闭" }
                    }
                }
            }
        }
    }
}

#[component]
fn InsertForm(
    ctx: InsertContext,
    code: bool,
    default_note_kind: NoteKind,
    mut busy: Signal<bool>,
    on_close: EventHandler<()>,
) -> Element {
    let mut text = use_signal(|| ctx.text.clone());
    let mut language = use_signal(|| ctx.language.clone());
    let mut prefix = use_signal(String::new);
    let mut existing = use_signal(String::new);
    let mut error = use_signal(String::new);
    let target = ctx.target;
    let submit = move |unwrap: bool| {
        if busy() {
            return;
        }
        let payload = if code {
            let language = language().trim().to_owned();
            if !unwrap && language.contains(['`', '\r', '\n']) {
                error.set("语言标记中不能包含反引号或换行".into());
                return;
            }
            serde_json::json!({ "language": language, "text": text(), "unwrap": unwrap })
        } else if existing.read().is_empty() {
            let content = text().trim().to_owned();
            if content.is_empty() {
                error.set("请填写引注内容".into());
                return;
            }
            serde_json::json!({ "id": format!("{}{}", prefix(), ctx.next), "text": content })
        } else {
            serde_json::json!({ "id": existing() })
        };
        busy.set(true);
        let script =
            format!("return window.InfiniteMarkdownEditor.applyTextInsert({target}, {payload});");
        spawn(async move {
            let result = eval_reply::<bool>(&script).await;
            busy.set(false);
            if matches!(result, Ok(true)) {
                on_close.call(());
            } else {
                error.set("文档或选区已变化，请返回正文重新选择。".into());
            }
        });
    };
    let apply = use_callback(submit);
    rsx! {
        div { class: "dialog-body",
            if code {
                label { class: "dialog-label", "代码",
                    textarea { class: "dialog-input", rows: 10, spellcheck: false, wrap: "off",
                        placeholder: "粘贴代码，或留空后在正文中输入",
                        onmounted: move |event| async move { let _ = event.data().set_focus(true).await; },
                        value: text(), disabled: busy(), oninput: move |event| text.set(event.value()),
                    }
                }
                label { class: "dialog-label", "代码语言",
                    input { class: "dialog-input", list: "code-languages", placeholder: "纯文本（可输入语言）",
                        spellcheck: false, value: language(), disabled: busy(),
                        oninput: move |event| { language.set(event.value()); error.set(String::new()); },
                    }
                }
                datalist { id: "code-languages",
                    for name in ["rust", "python", "javascript", "typescript", "html", "css", "json", "sql", "bash", "go", "java", "cpp", "c", "markdown"] {
                        option { value: name }
                    }
                }
            } else {
                if existing.read().is_empty() {
                    label { class: "dialog-label", "引注内容",
                        textarea { class: "dialog-input", rows: 4, placeholder: "作者，《书名》，出版年份，第 12 页。",
                            onmounted: move |event| async move { let _ = event.data().set_focus(true).await; },
                            value: text(), disabled: busy(),
                            oninput: move |event| { text.set(event.value()); error.set(String::new()); },
                        }
                    }
                }
                if !ctx.notes.is_empty() {
                    label { class: "dialog-label", "新建或复用",
                        select { class: "dialog-input", value: existing(), disabled: busy(),
                            onchange: move |event| { existing.set(event.value()); error.set(String::new()); },
                            option { value: "", "新建引注" }
                            for note in &ctx.notes {
                                option { value: note.id.clone(), "{note.label}  {note.summary}" }
                            }
                        }
                    }
                }
                if existing.read().is_empty() {
                    label { class: "dialog-label", "注释类型",
                        select { class: "dialog-input", value: prefix(), disabled: busy(),
                            onchange: move |event| prefix.set(event.value()),
                            option { value: "", "跟随文档（{default_note_kind.label()}）" }
                            option { value: "f", "脚注" }
                            option { value: "e", "尾注" }
                        }
                    }
                }
            }
            if !error.read().is_empty() { p { role: "alert", "{error}" } }
        }
        footer { class: "dialog-footer",
            if ctx.editing {
                button { class: "dialog-btn unwrap-code", disabled: busy(), onclick: move |_| apply.call(true), "转为正文" }
            }
            button { class: "dialog-btn", disabled: busy(), onclick: move |_| on_close.call(()), "取消" }
            button { class: "dialog-btn primary", disabled: busy(), onclick: move |_| apply.call(false),
                if ctx.editing { "应用" } else { "插入" }
            }
        }
    }
}
