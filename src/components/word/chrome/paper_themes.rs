use super::save_library;
use super::views::ToolIcon;
use crate::document::{CustomPaperTheme, PaperTheme, MAX_SAVED_THEMES, MAX_THEME_BYTES};
use dioxus::prelude::*;

const LIBRARY_KEY: &str = "infinite-editor.paper-themes.v1";

pub(in crate::components::word) fn use_paper_theme_library() -> Signal<Vec<CustomPaperTheme>> {
    let mut library = use_signal(Vec::new);
    use_effect(move || {
        spawn(async move {
            let script = format!(
                "try {{return localStorage.getItem('{LIBRARY_KEY}') || '';}} catch (_) {{return '';}}"
            );
            if let Ok(source) = document::eval(&script).join::<String>().await {
                if source.len() as u64 <= MAX_THEME_BYTES * MAX_SAVED_THEMES as u64 {
                    if let Ok(mut stored) = serde_json::from_str::<Vec<CustomPaperTheme>>(&source) {
                        stored.retain(|theme| theme.validate().is_ok());
                        stored.truncate(MAX_SAVED_THEMES);
                        // The first user import takes precedence if it finished before startup.
                        if library.peek().is_empty() {
                            library.set(stored);
                        }
                    }
                }
            }
        });
    });
    library
}

// Keep specialist journal styles available without crowding the main strip.
const FEATURED: usize = 6;

#[component]
fn TemplateSample(theme: PaperTheme) -> Element {
    let headline = match theme {
        PaperTheme::Original => "Document",
        PaperTheme::Newspaper => "城市早报",
        PaperTheme::Official => "关于工作的通知",
        PaperTheme::Humanities => "文学与社会",
        PaperTheme::Thesis => "学位论文",
        _ => "Research",
    };
    rsx! {
        span { class: "paper-theme-sample sample-{theme.key()}", aria_hidden: "true",
            span { class: "sample-title", "{headline}" }
            span { class: "sample-body",
                span { class: "sample-lines" }
                span { class: "sample-lines" }
            }
        }
    }
}

#[component]
pub(super) fn PaperThemes(
    layout: crate::document::LayoutDocument,
    mut library: Signal<Vec<CustomPaperTheme>>,
    document_revision: Signal<u64>,
    on_select: EventHandler<PaperTheme>,
    on_custom_theme: EventHandler<CustomPaperTheme>,
) -> Element {
    let mut message = use_signal(String::new);
    let mut busy = use_signal(|| false);
    let selected = layout.paper_theme;
    let custom_selected = layout.custom_paper_theme.clone();
    let mut base = crate::document::LayoutDocument::default();
    if let Some(theme) = &custom_selected {
        let _ = theme.apply(&mut base);
    } else {
        selected.apply(&mut base);
    }
    let customized = base.paper != layout.paper
        || base.margins != layout.margins
        || base.typography != layout.typography;
    let custom_id = custom_selected.as_ref().map(|theme| theme.id.as_str());
    let more = &PaperTheme::ALL[FEATURED..];
    let selected_key = custom_id.map(str::to_owned).unwrap_or_else(|| {
        if more.contains(&selected) {
            format!("builtin:{}", selected.key())
        } else {
            String::new()
        }
    });
    let saved = library.read();
    let detached = custom_selected
        .as_ref()
        .filter(|theme| !saved.iter().any(|item| item.id == theme.id));

    rsx! {
        div { class: "paper-theme-gallery", role: "group", aria_label: "文档排版",
            div { class: "paper-theme-cards", role: "group", aria_label: "内置排版样式", tabindex: 0,
                for theme in PaperTheme::ALL.into_iter().take(FEATURED) {
                    button {
                        key: "{theme.key()}",
                        class: if custom_selected.is_none() && selected == theme { "paper-theme-card selected" } else { "paper-theme-card" },
                        r#type: "button",
                        aria_pressed: custom_selected.is_none() && selected == theme,
                        title: "{theme.description()} · {theme.specification()}",
                        "data-paper-theme": theme.key(),
                        onclick: move |_| { message.set(String::new()); on_select.call(theme); },
                        TemplateSample { theme }
                        span { class: "paper-theme-card-name", "{theme.label()}" }
                        if custom_selected.is_none() && selected == theme && customized {
                            span { class: "template-modified", title: "已自定义", "已自定义" }
                        }
                    }
                }
            }
            div { class: "paper-theme-help",
                div { class: "paper-theme-library",
                    label { class: "template-chooser",
                        ToolIcon { icon: "library" }
                        select { class: "ribbon-select",
                            aria_label: "更多排版模板",
                            value: selected_key.clone(),
                            onchange: move |event| {
                                let key = event.value();
                                message.set(String::new());
                                if let Some(id) = key.strip_prefix("builtin:") {
                                    if let Some(theme) = more.iter().find(|item| item.key() == id) {
                                        on_select.call(*theme);
                                    }
                                } else if let Some(theme) = library.peek().iter().find(|theme| theme.id == key).cloned() {
                                    on_custom_theme.call(theme);
                                }
                            },
                            option { value: "", selected: selected_key.is_empty(), disabled: true, "更多模板" }
                            optgroup { label: "期刊与审稿",
                                for theme in more {
                                    option { value: "builtin:{theme.key()}", selected: selected_key == format!("builtin:{}", theme.key()), "{theme.label()}" }
                                }
                            }
                            if let Some(theme) = detached {
                                option { value: "{theme.id}", selected: true, "{theme.name}（当前文档）" }
                            }
                            if !saved.is_empty() {
                                optgroup { label: "我的模板",
                                    for theme in saved.iter() {
                                        option { key: "{theme.id}", value: "{theme.id}", selected: selected_key == theme.id,
                                            title: theme.specification(), "{theme.name}" }
                                    }
                                }
                            }
                        }
                    }
                    if let Some(id) = custom_id.filter(|id| saved.iter().any(|theme| theme.id == *id)) {
                        {
                            let id = id.to_string();
                            rsx! {
                                button {
                                    class: "paper-theme-remove", r#type: "button",
                                    aria_label: "从模板库移除当前模板", title: "从模板库移除，文档仍保留当前样式",
                                    disabled: busy(),
                                    onclick: move |_| {
                                        let mut next = library();
                                        next.retain(|theme| theme.id != id);
                                        busy.set(true);
                                        spawn(async move {
                                            match save_library(LIBRARY_KEY, &next).await {
                                                Ok(()) => { library.set(next); message.set("已从模板库移除".into()); }
                                                Err(error) => message.set(error),
                                            }
                                            busy.set(false);
                                        });
                                    },
                                    "×"
                                }
                            }
                        }
                    }
                }
                div { class: "paper-theme-actions",
                    label { class: "paper-theme-import",
                        ToolIcon { icon: "import" }
                        if busy() { "处理中…" } else { "导入模板" }
                        input {
                            r#type: "file", accept: ".ietheme,.toml",
                            aria_label: "导入排版模板",
                            disabled: busy(),
                            onchange: move |event| {
                                let Some(file) = event.files().into_iter().next() else { return; };
                                if file.size() > MAX_THEME_BYTES {
                                    message.set("模板文件不能超过 16 KiB".into());
                                    return;
                                }
                                let revision = *document_revision.peek();
                                busy.set(true);
                                spawn(async move {
                                    let theme = file.read_bytes().await
                                        .map_err(|error| format!("无法读取模板：{error}"))
                                        .and_then(|bytes| CustomPaperTheme::parse(&bytes));
                                    match theme {
                                        Ok(theme) => {
                                            let mut saved = library();
                                            if let Some(item) = saved.iter_mut().find(|item| item.id == theme.id) {
                                                *item = theme.clone();
                                            } else if saved.len() < MAX_SAVED_THEMES {
                                                saved.push(theme.clone());
                                            } else {
                                                busy.set(false);
                                                message.set("模板库已满，请移除一个主题后再导入".into());
                                                return;
                                            }
                                            let result = save_library(LIBRARY_KEY, &saved).await;
                                            busy.set(false);
                                            if let Err(error) = result {
                                                message.set(error);
                                                return;
                                            }
                                            library.set(saved);
                                            if revision == *document_revision.peek() {
                                                on_custom_theme.call(theme);
                                                message.set("已保存到模板库".into());
                                            } else {
                                                message.set("已导入模板，可从模板库应用".into());
                                            }
                                        }
                                        Err(error) => { busy.set(false); message.set(error); }
                                    }
                                });
                            },
                        }
                    }
                    if !selected_key.is_empty() && customized { span { class: "library-modified", "已自定义" } }
                }
                if !message.read().is_empty() {
                    span { class: "paper-theme-message", role: "status", "{message}" }
                }
            }
        }
    }
}
