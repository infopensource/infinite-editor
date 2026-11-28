//! Shared source snapshots and asynchronous status-bar statistics.
use crate::document::ProjectDocument;
use crate::engine::ParserGateway;
use dioxus::prelude::*;
use std::sync::Arc;

/// Copy the source once per change. Analysis and preview jobs share that copy
/// instead of each memo and task allocating another full-document String.
pub(crate) fn use_markdown_source(document: Signal<ProjectDocument>) -> Memo<Arc<str>> {
    use_memo(move || Arc::from(document.read().markdown.as_str()))
}

#[derive(Clone, PartialEq)]
enum SelectedCountText {
    Markdown(Arc<str>),
    Plain(Arc<str>),
}

#[derive(serde::Deserialize)]
struct SelectionStatus {
    selected: bool,
    #[serde(default)]
    markdown: Option<String>,
    #[serde(default)]
    text: Option<String>,
}

#[derive(Clone, Copy)]
pub(crate) struct DocumentStatistics {
    pub word_count: Signal<usize>,
    pub selection_active: Signal<bool>,
    pub selected_word_count: Signal<Option<usize>>,
    selected_source: Signal<Option<SelectedCountText>>,
}

impl DocumentStatistics {
    pub fn clear_selection(mut self) {
        self.selection_active.set(false);
        self.selected_source.set(None);
        self.selected_word_count.set(None);
    }

    pub fn update_selection(mut self, payload: &str) {
        let Ok(status) = serde_json::from_str::<SelectionStatus>(payload) else {
            return;
        };
        if *self.selection_active.peek() != status.selected {
            self.selection_active.set(status.selected);
        }
        let next = if !status.selected {
            None
        } else if let Some(text) = status.text {
            Some(SelectedCountText::Plain(text.into()))
        } else {
            status
                .markdown
                .map(|text| SelectedCountText::Markdown(text.into()))
        };
        if *self.selected_source.peek() != next {
            self.selected_word_count.set(None);
            self.selected_source.set(next);
        }
    }
}

pub(crate) fn use_document_statistics(source: Memo<Arc<str>>) -> DocumentStatistics {
    let mut word_count = use_signal(|| 0);
    let selection_active = use_signal(|| false);
    let selected_source = use_signal(|| None::<SelectedCountText>);
    let mut selected_word_count = use_signal(|| None);

    use_resource(move || {
        let requested = source();
        async move {
            let snapshot = requested.clone();
            if let Ok(count) = super::super::platform::background::run(move || {
                ParserGateway::markdown_rs().word_count(&snapshot)
            })
            .await
            {
                if Arc::ptr_eq(&source.peek(), &requested) && *word_count.peek() != count {
                    word_count.set(count);
                }
            }
        }
    });
    use_resource(move || {
        let requested = selected_source();
        async move {
            let Some(snapshot) = requested.clone() else {
                return;
            };
            if let Ok(count) = super::super::platform::background::run(move || {
                let parser = ParserGateway::markdown_rs();
                match snapshot {
                    SelectedCountText::Markdown(text) => parser.word_count(&text),
                    SelectedCountText::Plain(text) => parser.plain_text_word_count(&text),
                }
            })
            .await
            {
                if *selected_source.peek() == requested {
                    selected_word_count.set(Some(count));
                }
            }
        }
    });

    DocumentStatistics {
        word_count,
        selection_active,
        selected_source,
        selected_word_count,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn source_snapshots_share_storage_and_ignore_layout_changes() {
        fn app() -> Element {
            let mut document = use_signal(|| ProjectDocument::new("原文 😀".into()));
            let source = use_markdown_source(document);
            let first = source();
            assert!(Arc::ptr_eq(&first, &source()));
            document.write().layout.document.title = "新标题".into();
            assert!(Arc::ptr_eq(&first, &source()));
            document.write().markdown.push_str(" 新内容");
            let second = source();
            assert!(!Arc::ptr_eq(&first, &second));
            assert_eq!(&*first, "原文 😀");
            assert_eq!(&*second, "原文 😀 新内容");
            rsx! {}
        }
        VirtualDom::new(app).rebuild_in_place();
    }

    #[test]
    fn repeated_selection_status_preserves_counts_and_clear_discards_pending_source() {
        fn app() -> Element {
            let mut statistics = DocumentStatistics {
                word_count: use_signal(|| 10),
                selection_active: use_signal(|| false),
                selected_word_count: use_signal(|| None),
                selected_source: use_signal(|| None),
            };
            let payload = r#"{"selected":true,"text":"可见文本","markdown":"**可见文本**"}"#;
            statistics.update_selection(payload);
            assert!((statistics.selection_active)());
            assert!(matches!(&*statistics.selected_source.read(),
                Some(SelectedCountText::Plain(text)) if &**text == "可见文本"));
            statistics.selected_word_count.set(Some(4));
            statistics.update_selection(payload);
            statistics.update_selection("invalid payload");
            assert_eq!((statistics.selected_word_count)(), Some(4));

            statistics.update_selection(r#"{"selected":true,"markdown":"**new**"}"#);
            assert_eq!((statistics.selected_word_count)(), None);
            assert!(matches!(&*statistics.selected_source.read(),
                Some(SelectedCountText::Markdown(text)) if &**text == "**new**"));
            statistics.clear_selection();
            assert!(!(statistics.selection_active)());
            assert!(statistics.selected_source.read().is_none());
            assert_eq!((statistics.selected_word_count)(), None);
            assert_eq!((statistics.word_count)(), 10);
            rsx! {}
        }
        VirtualDom::new(app).rebuild_in_place();
    }
}
