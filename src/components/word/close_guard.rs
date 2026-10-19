use super::file_actions::{save_document_now, sync_document_from_editor};
use super::file_backstage::NewDocumentDialog;
use crate::document::{ProjectDocument, ResourceBundle};
use crate::storage::DocumentLocation;
use dioxus::prelude::*;

fn close_window() {
    #[cfg(feature = "desktop")]
    {
        let window = dioxus::desktop::window();
        window.set_close_behavior(dioxus::desktop::WindowCloseBehaviour::WindowCloses);
        window.close();
    }
}

#[component]
pub(super) fn CloseDocumentGuard(
    mut requested: Signal<bool>,
    document: Signal<ProjectDocument>,
    saved_document: Signal<ProjectDocument>,
    resources: Signal<ResourceBundle>,
    current_location: Signal<Option<DocumentLocation>>,
    mut status_hint: Signal<String>,
    document_revision: Signal<u64>,
    busy: bool,
) -> Element {
    let mut visible = use_signal(|| false);
    let mut checking = use_signal(|| false);
    let mut saving = use_signal(|| false);
    let mut feedback = use_signal(String::new);
    let mut busy = use_reactive!(|(busy)| busy);

    #[cfg(feature = "desktop")]
    dioxus::desktop::use_wry_event_handler(move |event, _| {
        if matches!(
            event,
            dioxus::desktop::tao::event::Event::WindowEvent {
                event: dioxus::desktop::WindowEvent::CloseRequested,
                ..
            }
        ) {
            requested.set(true);
        }
    });

    use_effect(move || {
        if !requested() {
            return;
        }
        requested.set(false);
        // Dioxus 0.7 hides native close requests before the next VDOM poll.
        // Restore the window here so the confirmation remains visible.
        #[cfg(feature = "desktop")]
        dioxus::desktop::window().set_visible(true);
        if *checking.peek() || *saving.peek() || *visible.peek() {
            return;
        }
        if busy() {
            status_hint.set("请先完成当前文件操作，再退出".into());
            return;
        }
        checking.set(true);
        let revision = *document_revision.peek();
        spawn(async move {
            let synced = sync_document_from_editor(document, status_hint).await;
            checking.set(false);
            if *document_revision.peek() != revision {
                status_hint.set("文档已切换，请重新尝试退出".into());
                return;
            }
            if synced && *document.peek() == *saved_document.peek() {
                close_window();
            } else {
                // Even a failed sync must offer Cancel and an explicit discard.
                feedback.set(if synced {
                    String::new()
                } else {
                    status_hint.peek().clone()
                });
                visible.set(true);
            }
        });
    });

    rsx! {
        NewDocumentDialog {
            visible: visible(),
            saving: saving(),
            status: feedback(),
            importing: false,
            opening: false,
            closing: true,
            on_cancel: move |_| visible.set(false),
            on_discard: move |_| {
                visible.set(false);
                close_window();
            },
            on_save: move |_| {
                if saving() { return; }
                saving.set(true);
                feedback.set(String::new());
                let revision = *document_revision.peek();
                spawn(async move {
                    let saved = save_document_now(document, resources, current_location, status_hint, saved_document).await;
                    // File pickers are asynchronous: edits made while saving must
                    // also be synchronized before deciding it is safe to exit.
                    let synced = saved && sync_document_from_editor(document, status_hint).await;
                    saving.set(false);
                    if *document_revision.peek() != revision {
                        feedback.set("文档已切换，请取消后重新尝试退出。".into());
                    } else if synced && *document.peek() == *saved_document.peek() {
                        close_window();
                    } else if synced {
                        feedback.set("保存期间文档有新修改，请再次保存或取消退出。".into());
                    } else {
                        feedback.set(status_hint.peek().clone());
                    }
                });
            },
        }
    }
}
