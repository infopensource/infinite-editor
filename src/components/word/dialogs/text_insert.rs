use super::super::platform::javascript::eval_reply;
use super::InsertKind;
use crate::document::NoteKind;
use dioxus::prelude::*;
use dioxus_primitives::dialog::{DialogContent, DialogRoot, DialogTitle};
use serde::Deserialize;

#[derive(Clone, PartialEq, Deserialize)]
struct ExistingNote {
    kind: NoteKind,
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
    on_close: EventHandler<()>,
) -> Element {
    let note = match kind {
        InsertKind::Note(kind) => Some(kind),
        _ => None,
    };
    let code = note.is_none();
    let initial_revision = use_hook(move || *revision.peek());
    let context = use_resource(move || async move {
        let mut context = eval_reply::<InsertContext>(&format!(
            "return window.InfiniteMarkdownEditor.textInsertContext({initial_revision}, {code});"
        ))
        .await?;
        if let Some(kind) = note {
            context.notes.retain(|item| item.kind == kind);
        }
        Ok::<_, String>(context)
    });
    let busy = use_signal(|| false);
    let result = context.read();
    let ready = match result.as_ref() {
        Some(Ok(ctx)) if ctx.error.is_empty() => Some(ctx),
        _ => None,
    };
    let title = if let Some(kind) = note {
        match kind {
            NoteKind::Footnote => "插入脚注",
            NoteKind::Endnote => "插入尾注",
        }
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
                    InsertForm { ctx: ctx.clone(), note, busy, on_close }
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
    note: Option<NoteKind>,
    mut busy: Signal<bool>,
    on_close: EventHandler<()>,
) -> Element {
    let mut text = use_signal(|| ctx.text.clone());
    let mut language = use_signal(|| ctx.language.clone());
    let code = note.is_none();
    let label = note.map(NoteKind::label).unwrap_or_default();
    let mut existing = use_signal(String::new);
    let mut error = use_signal(String::new);
    let target = ctx.target;
    let submit = move |unwrap: bool| {
        if busy() {
            return;
        }
        let payload = if let Some(kind) = note {
            if existing.read().is_empty() {
                let prefix = match kind {
                    NoteKind::Footnote => "f",
                    NoteKind::Endnote => "e",
                };
                serde_json::json!({ "id": format!("{prefix}{}", ctx.next), "newNote": true })
            } else {
                serde_json::json!({ "id": existing() })
            }
        } else {
            let language = language().trim().to_owned();
            if !unwrap && language.contains(['`', '\r', '\n']) {
                error.set("语言标记中不能包含反引号或换行".into());
                return;
            }
            serde_json::json!({ "language": language, "text": text(), "unwrap": unwrap })
        };
        busy.set(true);
        let script = format!(
            r#"
            const payload = {payload};
            if (payload.newNote) {{
                payload.inline = document.getElementById("note-input")?.noteEditor?.inline();
                if (!payload.inline) return null;
            }}
            return window.InfiniteMarkdownEditor.applyTextInsert({target}, payload);
            "#
        );
        spawn(async move {
            let result = eval_reply::<Option<bool>>(&script).await;
            busy.set(false);
            if matches!(result, Ok(None)) {
                error.set(format!("请填写{label}内容"));
            } else if matches!(result, Ok(Some(true))) {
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
                div {
                    id: "note-input", hidden: !existing.read().is_empty(),
                    oninput: move |_| { if !error.peek().is_empty() { error.set(String::new()); } },
                    onmounted: move |_| async move {
                        let _ = document::eval("window.InfiniteWysiwygEditor.installNoteInput()")
                            .join::<()>().await;
                    },
                }
                if !ctx.notes.is_empty() {
                    label { class: "dialog-label", "新建或复用",
                        select { class: "dialog-input", value: existing(), disabled: busy(),
                            onchange: move |event| { existing.set(event.value()); error.set(String::new()); },
                            option { value: "", "新建{label}" }
                            for note in &ctx.notes {
                                option { value: note.id.clone(), "{note.label}  {note.summary}" }
                            }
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
