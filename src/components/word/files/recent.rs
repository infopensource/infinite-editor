use dioxus::prelude::*;

#[cfg(feature = "desktop")]
use crate::settings::recent::History;

#[cfg(feature = "desktop")]
#[derive(Clone, Copy)]
pub(crate) struct RecentFiles {
    pub history: Signal<Result<History, String>>,
    pub open: Callback<std::path::PathBuf>,
    pub busy: Memo<bool>,
    pub error: Signal<Option<String>>,
}

#[cfg(feature = "desktop")]
pub(crate) fn update(change: impl FnOnce(&mut History)) {
    let RecentFiles {
        mut history,
        mut error,
        ..
    } = consume_context();
    let Ok(mut next) = history.peek().clone() else {
        return;
    };
    change(&mut next);
    if history.peek().as_ref() == Ok(&next) {
        return;
    }
    match next.save() {
        Ok(()) => {
            error.set(None);
            history.set(Ok(next));
        }
        Err(reason) => error.set(Some(format!("无法保存最近打开记录：{reason}"))),
    }
}

#[component]
pub(crate) fn RecentDocuments() -> Element {
    #[cfg(not(feature = "desktop"))]
    return rsx! {};
    #[cfg(feature = "desktop")]
    {
        let RecentFiles {
            history,
            open,
            busy,
            error,
        } = use_context();
        let history = history.read();
        let list = match history.as_ref() {
            Ok(list) => list,
            Err(error) => return rsx! { p { role: "alert", "无法读取最近打开记录：{error}" } },
        };
        let disabled = busy();
        rsx! {
            section { class: "recent-documents", aria_label: "最近打开",
                div { class: "recent-heading",
                    h2 { "最近打开" }
                    if !list.recent.is_empty() {
                        button {
                            disabled,
                            title: "保留已固定的文档，不删除本地文件",
                            onclick: move |_| update(|list| list.recent.clear()),
                            if list.pinned.is_empty() { "清空记录" } else { "清空未固定记录" }
                        }
                    }
                }
                if let Some(message) = error() {
                    p { role: "alert", "{message}" }
                }
                if list.pinned.is_empty() && list.recent.is_empty() {
                    p { class: "recent-empty", "暂无最近打开的文档" }
                }
                div { class: "recent-list",
                    for (pinned, path) in list.pinned.iter().map(|p| (true, p)).chain(list.recent.iter().map(|p| (false, p))) {
                        RecentRow {
                            key: "{path.display()}",
                            path: path.clone(), pinned, disabled, open,
                        }
                    }
                }
            }
        }
    }
}

#[cfg(feature = "desktop")]
#[component]
fn RecentRow(
    path: std::path::PathBuf,
    pinned: bool,
    disabled: bool,
    open: Callback<std::path::PathBuf>,
) -> Element {
    let name = super::actions::file_name_or(&path, "文档");
    let parent = path
        .parent()
        .map(|p| p.display().to_string())
        .unwrap_or_default();
    let pin_label = if pinned { "取消固定" } else { "固定" };
    let target = path.clone();
    let pin = path.clone();
    rsx! {
        div { class: "recent-row",
            button {
                class: "recent-open", disabled, title: "{path.display()}",
                onclick: move |_| open.call(target.clone()),
                strong { "{name}" }
                span { "{parent}" }
            }
            button {
                disabled, aria_pressed: pinned, aria_label: "{pin_label} {name}",
                onclick: move |_| update(|list| list.toggle_pin(&pin)),
                "{pin_label}"
            }
            button {
                disabled, title: "从列表移除 {name}，不删除本地文件", aria_label: "移除 {name}",
                onclick: move |_| update(|list| list.remove(&path)),
                "移除"
            }
        }
    }
}

#[cfg(all(test, feature = "desktop"))]
#[test]
fn recent_rows_distinguish_same_named_files_and_show_pinned_first() {
    fn app() -> Element {
        let history = use_signal(|| {
            Ok(History {
                pinned: vec!["team/notes.md".into()],
                recent: vec!["personal/notes.md".into()],
            })
        });
        let busy = use_memo(|| false);
        let error = use_signal(|| None);
        let open = use_callback(|_| {});
        use_context_provider(move || RecentFiles {
            history,
            open,
            busy,
            error,
        });
        rsx! { RecentDocuments {} }
    }

    let edits = VirtualDom::new(app).rebuild_to_vec().edits;
    let text: Vec<_> = edits
        .iter()
        .filter_map(|edit| match edit {
            dioxus::core::Mutation::CreateTextNode { value, .. } => Some(value.as_str()),
            _ => None,
        })
        .collect();
    // Dioxus can populate a template's text placeholders in reverse order.
    assert_eq!(
        text.iter().filter(|&&s| s == "notes.md").count(),
        2,
        "{text:?}"
    );
    for label in ["team", "personal", "取消固定", "固定"] {
        assert!(text.contains(&label), "{text:?}");
    }
    assert!(
        text.iter().position(|&s| s == "team") < text.iter().position(|&s| s == "personal"),
        "{text:?}"
    );
}
