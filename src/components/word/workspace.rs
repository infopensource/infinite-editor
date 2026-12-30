use super::chrome::{
    EditorView, ResizeHandles, RibbonPanel, RibbonTab, StatusBar, TabsRow, TitleBar,
};
use super::dialogs::{
    InsertDialog, InsertKind, OpenDocumentDialog, PageFurnitureDialogTemplate, UnsavedAction,
    UnsavedChangesDialog, WarningAlert,
};
use super::editor::analysis::{use_document_statistics, use_markdown_source};
use super::editor::session::run_markdown_command;
#[cfg(feature = "desktop")]
use super::editor::session::ClipboardPasteRequest;
use super::editor::session::{request_editor_mode, MarkdownChangeEnvelope, PageStatus};
use super::editor::{prosemirror, EditorSurface};
#[cfg(feature = "desktop")]
use super::files::actions::{browse_document_dialog, browse_import_dialog, file_name_or};
use super::files::actions::{
    handle_export_document, handle_save_as_document, save_document_now, sync_document_from_editor,
};
#[cfg(feature = "desktop")]
use super::files::history;
use super::files::backstage::FileBackstage;
use crate::document::{NoteKind, ProjectDocument, ResourceBundle};
use crate::engine::EditorMode;
use crate::storage::DocumentLocation;
use crate::theme::ThemeSettings;
#[cfg(feature = "desktop")]
use dioxus::html::HasFileData;
use dioxus::prelude::*;

use super::files::member_tabs::{apply_edits, MemberEditor, MemberKey};
use super::files::tabs::{DocumentTabBar, DocumentTabs, Draft, LiveDraft};

enum TabAction {
    Select(u64),
    Member(MemberKey),
    CloseMember(MemberKey),
    HideBody(MemberKey),
    Close(u64),
    Exit,
    New {
        package: bool,
    },
    #[cfg(feature = "desktop")]
    File(crate::import::StartupDocument),
}

#[component]
pub fn WordWorkspace() -> Element {
    let explorer = super::files::explorer::use_explorer();
    let mut active_tab = use_signal(|| RibbonTab::Home);
    let mut ribbon_collapsed = use_signal(|| false);
    let theme_library = super::chrome::use_paper_theme_library();
    let mut zoom = use_signal(|| 100u16);
    let mut fit_width = use_signal(|| true);
    let mut editor_mode = use_signal(|| EditorMode::Wysiwyg);
    let mut mode_switch_pending = use_signal(|| None::<(EditorMode, EditorMode, u64)>);
    let mut markdown_preview_open = use_signal(|| true);
    let split_ratio = use_signal(|| 50u8);
    let mut document = use_signal(|| ProjectDocument::new_package(String::new()));
    #[allow(unused_mut)] // Desktop auto-save updates the saved snapshot.
    let mut saved_document = use_signal(|| ProjectDocument::new_package(String::new()));
    let mut document_revision = use_signal(|| 0u64);
    let mut editor_revision = use_signal(|| 0u64);
    #[allow(unused_mut)]
    let mut resources = use_signal(ResourceBundle::default);
    let mut show_ruler = use_signal(|| true);
    let current_location = use_signal(|| None::<DocumentLocation>);
    #[allow(unused_mut)]
    let mut status_hint = use_signal(|| "就绪".to_string());
    use_context_provider(move || super::files::package::PackageSession {
        document,
        resources,
        location: current_location,
        revision: document_revision,
        editor_revision,
        status: status_hint,
    });
    let mut tabs = use_signal(DocumentTabs::default);
    let mut transaction_pending = use_signal(|| false);
    let mut save_pending = use_signal(|| false);
    let mut confirmation = use_signal(|| None::<UnsavedAction>);
    let mut exit_reviewed = use_signal(std::collections::BTreeSet::<u64>::new);
    let mut feedback = use_signal(String::new);
    let mut auto_save_enabled = use_signal(|| false);
    let mut auto_save_start_pending = use_signal(|| false);
    let mut auto_save_error = use_signal(|| None::<String>);
    let export_pending = use_signal(|| false);
    let mut insert_kind = use_signal(|| None::<InsertKind>);
    let mut open_dialog_visible = use_signal(|| false);
    let mut warning_alert = use_signal(|| None::<String>);
    let mut open_path_input = use_signal(String::new);
    let mut dialog_style_b = use_signal(|| false);
    let mut theme = use_signal(ThemeSettings::default);
    let mut global_note_kind = use_signal(NoteKind::default);
    use_effect(move || {
        let revision = document_revision();
        insert_kind.set(None);
        let pending = *mode_switch_pending.peek();
        if let Some((_, _, expected)) = pending {
            if expected != revision {
                mode_switch_pending.set(None);
            }
        }
    });
    #[cfg(feature = "desktop")]
    let mut startup_request = use_signal(|| Some(crate::import::startup_document()));
    use_effect(move || {
        #[cfg(feature = "desktop")]
        match crate::settings::load_auto_save() {
            Ok(enabled) => auto_save_enabled.set(enabled),
            Err(error) => status_hint.set(format!("读取自动保存设置失败：{error}")),
        }
        #[cfg(feature = "desktop")]
        match crate::settings::load_note_default() {
            Ok(kind) => global_note_kind.set(kind),
            Err(error) => status_hint.set(format!("读取注释设置失败：{error}")),
        }
        #[cfg(not(feature = "desktop"))]
        spawn(async move {
            let stored = document::eval(
                "return localStorage.getItem('infinite-editor.default-note-kind') || 'endnote';",
            )
            .join::<String>()
            .await;
            match stored {
                Ok(value) => match NoteKind::parse(&value) {
                    Some(kind) => global_note_kind.set(kind),
                    None => status_hint.set("全局默认注释类型无效，已使用尾注".into()),
                },
                Err(error) => status_hint.set(format!("读取注释设置失败：{error}")),
            }
        });
    });
    use_effect(move || {
        spawn(async move {
            let script = "try { return localStorage.getItem('infinite-editor.dialog-style') === 'b'; } catch (_) { return false; }";
            #[cfg(feature = "desktop")]
            let loaded_style = match crate::settings::load() {
                Ok(Some(style)) => Ok(style),
                Ok(None) => {
                    let style = document::eval(script).join::<bool>().await.unwrap_or(false);
                    crate::settings::save(style).map(|_| style)
                }
                Err(error) => Err(error),
            };
            #[cfg(not(feature = "desktop"))]
            let loaded_style = document::eval(script)
                .join::<bool>()
                .await
                .map_err(|error| error.to_string());
            if let Ok(style_b) = loaded_style.as_ref() {
                let style_b = *style_b;
                dialog_style_b.set(style_b);
                let _ = document::eval(if style_b {
                    "document.body.classList.add('dialog-style-b')"
                } else {
                    "document.body.classList.remove('dialog-style-b')"
                });
            } else if let Err(error) = loaded_style {
                status_hint.set(format!("读取设置失败：{error}"));
            }
        });
    });
    use_effect(move || {
        let dark = theme.read().mode == crate::theme::ThemeMode::Dark;
        let _ = document::eval(if dark {
            "document.body.classList.add('theme-dark')"
        } else {
            "document.body.classList.remove('theme-dark')"
        });
    });
    use_effect(move || {
        spawn(async move {
            #[cfg(feature = "desktop")]
            let loaded = crate::settings::load_theme().map(|stored| stored.unwrap_or_default());
            #[cfg(not(feature = "desktop"))]
            let loaded = document::eval("try { return localStorage.getItem('infinite-editor.theme') || ''; } catch (_) { return ''; }")
                .join::<String>().await
                .map_err(|error| error.to_string())
                .and_then(|stored| {
                    if stored.is_empty() { Ok(ThemeSettings::default()) }
                    else { serde_json::from_str::<ThemeSettings>(&stored).map_err(|error| error.to_string()) }
                });
            match loaded {
                Ok(settings) if ThemeSettings::valid_color(&settings.custom_color) => {
                    theme.set(settings)
                }
                Ok(_) => status_hint.set("主题颜色配置无效，已使用默认主题".into()),
                Err(error) => status_hint.set(format!("读取主题设置失败：{error}")),
            }
        });
    });
    #[allow(unused_mut)]
    let mut browse_pending = use_signal(|| false);
    let document_dirty = use_memo(move || {
        *document.read() != *saved_document.read() || tabs.read().members.dirty(tabs.read().active)
    });
    let mut set_auto_save = move |enabled: bool| {
        auto_save_enabled.set(enabled);
        #[cfg(feature = "desktop")]
        if let Err(error) = crate::settings::save_auto_save(enabled) {
            status_hint.set(format!("自动保存设置仅本次有效：{error}"));
        }
    };
    // A failed write pauses only the affected document.
    #[cfg(feature = "desktop")]
    use_future(move || async move {
        let period = std::time::Duration::from_secs(crate::config::AUTO_SAVE_INTERVAL_SECS);
        let mut interval = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            interval.tick().await;
            if !*auto_save_enabled.peek()
                || *transaction_pending.peek()
                || *save_pending.peek()
                || *auto_save_start_pending.peek()
                || confirmation.peek().is_some()
            {
                continue;
            }
            let due = tabs
                .peek()
                .parked
                .iter()
                .filter(|(id, tab)| {
                    tab.auto_save_error.is_none()
                        && tab.location.is_some()
                        && (tab.dirty() || tabs.peek().members.dirty(**id))
                })
                .map(|(&id, _)| id)
                .collect::<Vec<_>>();
            for id in due {
                let history = history::capture(id).await;
                if transaction_pending() || save_pending() { break; }
                let mut book = tabs.write();
                let DocumentTabs {
                    members, parked, ..
                } = &mut *book;
                let Some(tab) = parked.get_mut(&id) else { continue };
                if let Err(error) = members.apply_owner(id, &mut tab.document, &mut tab.resources) {
                    status_hint.set(error);
                    continue;
                }
                let location = tab.location.as_ref().unwrap();
                match crate::storage::save_document(location, &tab.document, &tab.resources) {
                    Ok(()) => {
                        tab.saved = tab.document.clone();
                        history::commit(history, id, Some(location), location, &tab.saved, status_hint);
                    }
                    Err(error) => {
                        tab.auto_save_error = Some(format!(
                            "自动保存失败：{error}。请检查后重新开启，或手动保存。"
                        ));
                        status_hint.set(format!(
                            "{} 自动保存失败：{error}",
                            location.path().display()
                        ));
                    }
                }
            }
            if auto_save_error.peek().is_some() || !*document_dirty.peek() {
                continue;
            }
            let Some(location) = current_location.peek().clone() else {
                continue;
            };
            if let Err(error) = apply_edits(tabs, document, resources) {
                status_hint.set(error);
                continue;
            }
            let id = tabs.peek().active;
            let history = history::capture(id).await;
            if transaction_pending() || save_pending() || tabs.peek().active != id || current_location.peek().as_ref() != Some(&location) {
                continue;
            }
            let snapshot = document.peek().clone();
            match crate::storage::save_document(&location, &snapshot, &resources.peek()) {
                Ok(()) => {
                    saved_document.set(snapshot);
                    auto_save_error.set(None);
                    status_hint.set(format!("已保存 {}", file_name_or(location.path(), "文档")));
                    history::commit(history, id, Some(&location), &location, &saved_document.peek(), status_hint);
                }
                Err(error) => {
                    status_hint.set(format!("自动保存失败：{error}"));
                    auto_save_error.set(Some(format!(
                        "自动保存失败：{error}。请检查后重新开启，或手动保存。"
                    )));
                }
            }
        }
    });
    let layout = use_memo(move || document.read().layout.clone());
    let current_layout = layout();
    let title_name =
        super::files::actions::document_file_name(&document.read(), current_location().as_ref());
    let source = use_markdown_source(document);
    let statistics = use_document_statistics(source);
    let word_count = statistics.word_count;
    let selection_active = statistics.selection_active;
    let selected_word_count = statistics.selected_word_count;
    let mut page_status = use_signal(|| PageStatus {
        current: 1,
        total: 1,
    });
    let paper = current_layout.paper.clone();
    let margins = current_layout.margins.clone();

    let mut in_table = use_signal(|| false);
    let live = LiveDraft {
        document,
        saved: saved_document,
        resources,
        location: current_location,
        mode: editor_mode,
        preview: markdown_preview_open,
        auto_save_error,
    };
    #[cfg(feature = "desktop")]
    let history_initial = use_memo(move || {
        let _ = document_revision();
        history::initial(current_location.peek().as_ref(), tabs.peek().active, &document.peek())
    });
    #[cfg(feature = "desktop")]
    use_effect(move || {
        if let Some(message) = &history_initial.read().warning {
            status_hint.set(message.clone());
        }
    });
    #[cfg(feature = "desktop")]
    let history_seed = rsx! { history::HistorySeed { initial: history_initial } };
    #[cfg(not(feature = "desktop"))]
    let history_seed = rsx! {};
    let auto_save_active = move || live.auto_save_active(auto_save_enabled());
    let mut reset_surface = move || {
        document_revision.with_mut(|revision| *revision += 1);
        editor_revision.set(0);
        in_table.set(false);
        statistics.clear_selection();
        page_status.set(PageStatus {
            current: 1,
            total: 1,
        });
        active_tab.set(RibbonTab::Home);
    };
    let busy = move || {
        transaction_pending()
            || save_pending()
            || confirmation().is_some()
            || export_pending()
            || auto_save_start_pending()
            || browse_pending()
            || mode_switch_pending().is_some()
    };
    let save_current = use_callback(move |_| {
        if busy() {
            return;
        }
        save_pending.set(true);
        spawn(async move {
            save_document_now(
                tabs,
                document_revision(),
                document,
                resources,
                current_location,
                status_hint,
                saved_document,
            )
            .await;
            save_pending.set(false);
        });
    });
    // On exit, visit every dirty document. The dialog always names the file
    // that Save/Discard applies to, including a previously inactive tab.
    let mut finish_close = move |action| {
        confirmation.set(None);
        if action == UnsavedAction::Close {
            exit_reviewed.write().insert(tabs.peek().active);
            let next = tabs
                .peek()
                .parked
                .iter()
                .find(|(id, draft)| {
                    !exit_reviewed.peek().contains(id)
                        && (draft.dirty() || tabs.peek().members.dirty(**id))
                })
                .map(|(&id, _)| id);
            if let Some(id) = next {
                tabs.write().activate(id, live);
                reset_surface();
                feedback.set(String::new());
                confirmation.set(Some(action));
            } else {
                super::files::close_guard::close_window();
            }
        } else {
            tabs.write().close_active(live);
            reset_surface();
            status_hint.set("已关闭标签页".into());
        }
    };

    let navigate = use_callback(move |action: TabAction| {
        if busy() {
            if confirmation.peek().is_none() {
                status_hint.set("请先完成当前文件操作".into());
            }
            return;
        }
        let active = tabs.peek().active;
        let action = if let TabAction::Close(id) = action {
            let sibling = tabs
                .peek()
                .members
                .open
                .iter()
                .find(|tab| tab.key.owner == id)
                .map(|tab| tab.key.clone());
            if let Some(key) = sibling {
                if id != active || tabs.peek().members.selected.is_some() {
                    tabs.write().hidden_body.insert(id);
                    return;
                }
                TabAction::HideBody(key)
            } else {
                action
            }
        } else {
            action
        };
        if matches!(action, TabAction::Select(id) if id == active)
            && tabs.peek().members.selected.is_none()
        {
            active_tab.set(RibbonTab::Home);
            return;
        }
        if let TabAction::Member(ref key) = action {
            if tabs.peek().members.selected.as_ref() == Some(key) {
                return;
            }
        }
        if let TabAction::CloseMember(ref key) = action {
            let book = tabs.peek();
            if book.members.selected.as_ref() != Some(key)
                && book
                    .members
                    .open
                    .iter()
                    .any(|t| t.key == *key && t.edit.is_none())
            {
                drop(book);
                let mut book = tabs.write();
                book.members.open.retain(|t| t.key != *key);
                if !book.members.open.iter().any(|t| t.key.owner == key.owner) {
                    book.hidden_body.remove(&key.owner);
                }
                return;
            }
        }
        if let TabAction::Close(id) = action {
            if tabs
                .peek()
                .parked
                .get(&id)
                .is_some_and(|draft| !draft.dirty() && !tabs.peek().members.dirty(id))
            {
                tabs.write().parked.remove(&id);
                tabs.write().members.remove_owner(id);
                tabs.write().hidden_body.remove(&id);
                let _ = document::eval(&format!("window.InfiniteMarkdownEditor?.forgetTab({id});"));
                return;
            }
        }
        if matches!(action, TabAction::Exit) {
            exit_reviewed.write().clear();
        }
        transaction_pending.set(true);
        spawn(async move {
            let result: Result<(), String> = async {
                let revision = document_revision();
                let mut message = String::new();
                let mut next_id = None;
                #[allow(unused_mut)]
                let mut warning = None;
                let next = match action {
                    TabAction::New { package } => {
                        message = "已新建文档".into();
                        let blank = if package {
                            ProjectDocument::new_package(String::new())
                        } else {
                            ProjectDocument::new(String::new())
                        };
                        Some(Draft::new(blank))
                    }
                    #[cfg(feature = "desktop")]
                    TabAction::File(ref request) => {
                        if let crate::import::StartupDocument::Open(path) = request {
                            if current_location
                                .peek()
                                .as_ref()
                                .is_some_and(|l| super::files::tabs::same_file(l.path(), path))
                            {
                                if tabs.peek().members.selected.is_none() {
                                    super::files::recent::update(|list| list.record(path));
                                    active_tab.set(RibbonTab::Home);
                                    return Ok(());
                                }
                                next_id = Some(active);
                            } else {
                                next_id = tabs.peek().parked_at(path);
                            }
                        }
                        if next_id.is_some() {
                            None
                        } else {
                            status_hint.set("正在读取文档…".into());
                            let request = request.clone();
                            let (draft, status, alert) =
                                super::platform::background::run(move || Draft::from_file(request))
                                    .await??;
                            message = status;
                            warning = alert;
                            Some(draft)
                        }
                    }
                    TabAction::Member(ref key) | TabAction::CloseMember(ref key) => {
                        next_id = (key.owner != active).then_some(key.owner);
                        None
                    }
                    TabAction::Select(id) | TabAction::Close(id)
                        if id != active || matches!(action, TabAction::Select(_)) =>
                    {
                        next_id = Some(id);
                        None
                    }
                    _ => None,
                };
                // Flush after disk I/O so typing during a slow load stays with its tab.
                let synced = sync_document_from_editor(revision, document, status_hint).await;
                let exiting = matches!(action, TabAction::Exit);
                if !synced && !exiting {
                    return Ok(());
                }
                let previous = tabs.peek().members.selected.clone();
                if let Some(key) = previous {
                    if tabs.peek().members.dirty(key.owner) {
                        let _ = tabs.write().members.apply(
                            &key,
                            &mut document.write(),
                            &mut resources.write(),
                        );
                    }
                }
                if let Some(id) = next_id {
                    tabs.write().activate(id, live);
                    reset_surface();
                    message = format!(
                        "已切换到 {}",
                        super::files::actions::document_file_name(
                            &document.peek(),
                            current_location.peek().as_ref()
                        )
                    );
                } else if let Some(draft) = next {
                    let reuse = active == 0
                        && tabs.peek().members.open.is_empty()
                        && tabs.peek().parked.is_empty()
                        && current_location.peek().is_none()
                        && *document.peek() == *saved_document.peek();
                    tabs.write().open(live, draft, reuse);
                    reset_surface();
                    warning_alert.set(warning);
                }
                #[cfg(feature = "desktop")]
                if let TabAction::File(crate::import::StartupDocument::Open(_)) = &action {
                    if let Some(location) = current_location.peek().as_ref() {
                        super::files::recent::update(|list| list.record(location.path()));
                    }
                }
                match &action {
                    TabAction::Member(key) | TabAction::HideBody(key) => {
                        if matches!(action, TabAction::HideBody(_)) {
                            tabs.write().hidden_body.insert(key.owner);
                        }
                        status_hint.set(format!("已打开 {}", key.path));
                        tabs.write().members.select(key.clone());
                        reset_surface();
                        return Ok(());
                    }
                    TabAction::CloseMember(key) => {
                        tabs.write().members.select(key.clone());
                        reset_surface();
                        tabs.write().members.apply(
                            key,
                            &mut document.write(),
                            &mut resources.write(),
                        )?;
                        tabs.write().members.open.retain(|t| t.key != *key);
                        tabs.write().members.selected = None;
                        tabs.write().hidden_body.remove(&key.owner);
                        return Ok(());
                    }
                    _ => {}
                }
                let closing = match action {
                    TabAction::Close(_) => Some(UnsavedAction::CloseTab),
                    TabAction::Exit => Some(UnsavedAction::Close),
                    _ => None,
                };
                if let Some(action) = closing {
                    if !synced
                        || *document.peek() != *saved_document.peek()
                        || tabs.peek().members.dirty(tabs.peek().active)
                    {
                        feedback.set(if synced {
                            String::new()
                        } else {
                            status_hint.peek().clone()
                        });
                        confirmation.set(Some(action));
                    } else {
                        finish_close(action);
                    }
                } else if !message.is_empty() {
                    status_hint.set(message);
                }
                Ok(())
            }
            .await;
            if let Err(error) = result {
                status_hint.set(error);
            }
            transaction_pending.set(false);
        });
    });
    let open_member = use_callback(move |path| {
        let owner = tabs.peek().active;
        if document
            .peek()
            .package
            .as_ref()
            .is_some_and(|package| package.document == path)
        {
            navigate.call(TabAction::Select(owner));
        } else {
            navigate.call(TabAction::Member(MemberKey { owner, path }));
        }
    });
    let package_owner = use_memo(move || tabs.read().active);
    let member_path = use_memo(move || {
        tabs.read()
            .members
            .selected
            .as_ref()
            .map(|key| key.path.clone())
            .or_else(|| document.read().package.as_ref().map(|p| p.document.clone()))
    });
    use_context_provider(|| super::files::package_browser::PackageEditor {
        open: open_member,
        selected: member_path,
        owner: package_owner,
    });
    let selected_member = tabs.read().members.selected.clone();
    let close_window = use_callback(move |_| navigate.call(TabAction::Exit));
    super::files::close_guard::use_window_close(close_window);
    #[cfg(feature = "desktop")]
    let mut open_dropped_paths = move |paths: Vec<std::path::PathBuf>| {
        if paths.len() != 1 {
            status_hint.set("请一次只拖入一个文件".into());
            return;
        }
        match crate::import::classify_startup_path(paths.into_iter().next().unwrap()) {
            Ok(request) => navigate.call(TabAction::File(request)),
            Err(error) => status_hint.set(error),
        }
    };
    #[cfg(feature = "desktop")]
    {
        let history = use_signal(crate::settings::recent::History::load);
        let error = use_signal(|| None);
        let busy = use_memo(busy);
        let open = use_callback(move |path| {
            if busy() {
                return;
            }
            open_dialog_visible.set(false);
            navigate.call(TabAction::File(crate::import::StartupDocument::Open(path)));
        });
        use_context_provider(move || super::files::recent::RecentFiles {
            history,
            open,
            busy,
            error,
        });
    }
    let view = EditorView::current(editor_mode(), markdown_preview_open());

    let mut on_view = move |next: EditorView| {
        if mode_switch_pending().is_some() || tabs.peek().members.selected.is_some() {
            return;
        }
        if active_tab() == RibbonTab::File {
            active_tab.set(RibbonTab::Home);
        }
        let target = if next == EditorView::Rich {
            EditorMode::Wysiwyg
        } else {
            markdown_preview_open.set(next == EditorView::Split);
            EditorMode::MarkdownSource
        };
        request_editor_mode(
            target,
            editor_mode,
            mode_switch_pending,
            document,
            document_revision,
            editor_revision,
            status_hint,
        );
    };
    let mut on_editor_command = move |command: String| {
        if let Some(kind) = NoteKind::parse(&command) {
            insert_kind.set(Some(InsertKind::Note(kind)));
        } else if command == "code_block" {
            insert_kind.set(Some(InsertKind::CodeBlock));
        } else if command == "image" {
            insert_kind.set(Some(InsertKind::Image));
        } else if command == "formula" {
            insert_kind.set(Some(InsertKind::Formula));
        } else if command == "page_furniture" {
            let _ = document::eval("const prepared = window.InfiniteWysiwygEditor?.prepareModeSwitch('infinite-prosemirror-host'); if (!prepared?.deferred) window.InfiniteMarkdownEditor?.openPageFurniture();");
        } else if editor_mode() == EditorMode::Wysiwyg {
            prosemirror::run_command(command);
        } else {
            run_markdown_command(command);
        }
    };
    let mut open_document = move || {
        open_dialog_visible.set(true);
        if let Some(location) = current_location() {
            open_path_input.set(location.path().display().to_string());
        }
    };
    let theme_settings = theme();
    let mut shell_class = format!("word-shell {}", theme_settings.class());
    let ribbon_visible = active_tab() != RibbonTab::File && selected_member.is_none() && !ribbon_collapsed();
    if !ribbon_visible {
        shell_class.push_str(" file-mode");
    }
    if dialog_style_b() {
        shell_class.push_str(" dialog-style-b");
    }
    #[cfg(all(feature = "desktop", target_os = "linux"))]
    let drop_bridge = rsx! {
        textarea {
            id: "desktop-file-drop-bridge",
            class: "markdown-editor-bridge",
            oninput: move |event| {
                match serde_json::from_str::<Vec<String>>(&event.value())
                    .map_err(|error| error.to_string())
                    .and_then(|urls| crate::import::paths_from_dropped_file_urls(&urls.join("\n"))) {
                    Ok(paths) => open_dropped_paths(paths),
                    Err(error) => status_hint.set(error),
                }
            },
        }
    };
    #[cfg(not(all(feature = "desktop", target_os = "linux")))]
    let drop_bridge = rsx! {};
    rsx! {
        div { class: shell_class, style: theme_settings.style(),
            ondragover: move |event| {
                #[cfg(feature = "desktop")]
                if !event.data().files().is_empty() {
                    event.prevent_default();
                }
                #[cfg(not(feature = "desktop"))]
                let _ = event;
            },
            ondrop: move |event| {
                #[cfg(feature = "desktop")]
                {
                    let transfer = event.data().data_transfer();
                    let uri_list = transfer.get_data("text/uri-list").filter(|value| !value.is_empty());
                    let plain = transfer.get_data("text/plain").filter(|value| !value.is_empty());
                    let paths = if let Some(uris) = uri_list.or_else(|| plain.clone().filter(|value| value.trim().starts_with("file:"))) {
                        match crate::import::paths_from_dropped_file_urls(&uris) {
                            Ok(paths) => paths,
                            Err(error) => { status_hint.set(error); return; }
                        }
                    } else {
                        // Dioxus retains native hover paths after a drag leaves. A later
                        // ordinary text drop must not reopen the previous file.
                        if plain.is_some() && transfer.files().is_empty() { return; }
                        event.data().files().iter().map(|file| file.path()).collect()
                    };
                    if paths.is_empty() { return; }
                    event.prevent_default();
                    event.stop_propagation();
                    open_dropped_paths(paths);
                }
                #[cfg(not(feature = "desktop"))]
                let _ = event;
            },
            "data-page-furniture": serde_json::to_string(&current_layout.page_furniture).unwrap_or_default(),
            "data-page-layout": serde_json::to_string(&current_layout).unwrap_or_default(),
            "data-document-tab": tabs.read().active.to_string(),
            "data-member-selected": selected_member.is_some().to_string(),
            "data-document-revision": document_revision().to_string(),
            {drop_bridge}
            {history_seed}
            if cfg!(feature = "desktop") {
                input {
                    id: "document-history-bridge", r#type: "hidden",
                    oninput: move |_event| {
                        #[cfg(feature = "desktop")]
                        if let Err(error) = history::receive(&_event.value(), document_revision(), editor_revision(),
                            tabs.peek().active, live, &history_initial.peek(), status_hint) {
                            status_hint.set(format!("文档历史：{error}"));
                        }
                    }
                }
            }
            input {
                id: "shortcut-bridge", r#type: "hidden",
                oninput: move |event| {
                    if busy() { return; }
                    let command = event.value();
                    match command.as_str() {
                        "new" | "new_markdown" => navigate.call(TabAction::New { package: command == "new" }),
                        "open" => open_document(),
                        "view_rich" => on_view(EditorView::Rich),
                        "view_source" => on_view(EditorView::Source),
                        "view_split" => on_view(EditorView::Split),
                        "ribbon" => ribbon_collapsed.toggle(),
                        "ruler" => show_ruler.toggle(),
                        "image" | "formula" | "footnote" | "endnote" | "code_block" | "page_furniture" => on_editor_command(command),
                        _ => {}
                    }
                },
            }
            ResizeHandles {}
            PageFurnitureDialogTemplate {}
            if let Some(kind) = insert_kind() {
                InsertDialog { kind, document, resources, revision: document_revision,
                    on_close: move |_| {
                        insert_kind.set(None);
                        let _ = document::eval("requestAnimationFrame(() => document.querySelector('.editor-surface .ProseMirror, .editor-surface .cm-content')?.focus());");
                    }
                }
            }
            TitleBar {
                document_title: title_name.clone(),
                dirty: document_dirty(),
                save_status: status_hint(),
                auto_save_enabled: auto_save_active(),
                auto_save_start_pending: auto_save_start_pending(),
                auto_save_hint: auto_save_error().unwrap_or_else(|| {
                    if !cfg!(feature = "desktop") { "当前平台暂不支持自动保存到本地文件".into() }
                    else if auto_save_start_pending() { "正在保存文档；保存成功后开启自动保存".into() }
                    else if transaction_pending() { "正在打开文档，自动保存已暂停".into() }
                    else if auto_save_active() { format!("全局自动保存已开启，每 {} 秒保存有修改的文件", crate::config::AUTO_SAVE_INTERVAL_SECS) }
                    else if auto_save_enabled() { "首次保存成功后将自动开启自动保存，点击立即保存".into() }
                    else { "自动保存已关闭：请使用保存按钮或保存快捷键".into() }
                }),
                on_toggle_auto_save: move |_| {
                    if busy() { return; }
                    if auto_save_active() {
                        set_auto_save(false);
                        return;
                    }
                    auto_save_start_pending.set(true);
                    let revision = document_revision();
                    spawn(async move {
                        let saved = save_document_now(tabs, document_revision(), document, resources, current_location, status_hint, saved_document).await;
                        auto_save_start_pending.set(false);
                        if saved && document_revision() == revision && current_location().is_some() {
                            auto_save_error.set(None);
                            set_auto_save(true);
                        }
                    });
                },
                on_rename: move |name| {
                    if busy() { return; }
                    super::files::actions::rename_document(name, document, saved_document, current_location, status_hint);
                    let mut explorer = explorer;
                    explorer.refresh.with_mut(|value| *value = value.wrapping_add(1));
                },
                on_save: save_current,
                on_close: close_window,
                on_command: move |command: String| {
                    if tabs.peek().members.selected.is_some() {
                        if matches!(command.as_str(), "undo" | "redo") {
                            let _ = document::eval(&format!("document.querySelector('.package-text-editor')?.focus();document.execCommand('{command}');"));
                        }
                    } else if editor_mode() == EditorMode::Wysiwyg {
                        prosemirror::run_command(command);
                    } else {
                        run_markdown_command(command);
                    }
                },
            }
            input {
                id: "table-context-bridge", r#type: "hidden",
                oninput: move |event| {
                    let active = event.value() == "true";
                    in_table.set(active);
                    if !active && active_tab() == RibbonTab::Table { active_tab.set(RibbonTab::Home); }
                }
            }
            if selected_member.is_some() && active_tab() != RibbonTab::File {
                nav { class: "tabs-row", aria_label: "包内文件",
                    button { class: "tab-item", onclick: move |_| active_tab.set(RibbonTab::File), "文件" }
                    span { class: "member-breadcrumb", "{title_name} / {selected_member.as_ref().unwrap().path}" }
                }
            } else {
                TabsRow {
                    in_table: in_table() && view == EditorView::Rich,
                    active_tab: active_tab(),
                    expanded: ribbon_visible,
                    on_switch: move |tab| {
                        if tab != RibbonTab::File {
                            ribbon_collapsed.set(tab == active_tab() && !ribbon_collapsed());
                        }
                        active_tab.set(tab);
                    },
                }
            }
            if ribbon_visible {
                RibbonPanel {
                    split_ratio,
                    view, on_view, sidebar: explorer.panel, fit_width,
                    active_tab: active_tab(),
                    theme_library,
                    document_revision,
                    on_custom_theme: move |next: crate::document::CustomPaperTheme| {
                        match next.apply(&mut document.write().layout) {
                            Ok(()) => status_hint.set(format!("已应用「{}」", next.name)),
                            Err(error) => status_hint.set(error),
                        }
                    },
                    on_paper_theme_change: move |next: crate::document::PaperTheme| {
                        next.apply(&mut document.write().layout);
                        status_hint.set(format!("已应用{}，可在布局中继续调整", next.label()));
                    },
                    show_ruler: show_ruler(),
                    default_note_kind: document.read().layout.notes.default_kind,
                    global_note_kind: global_note_kind(),
                    on_default_note_kind_change: move |kind| document.write().layout.notes.default_kind = kind,
                    layout: current_layout.clone(),
                    on_layout_preset: move |preset: super::chrome::PaperPreset| {
                        let mut doc = document.write();
                        doc.layout.paper = preset.paper;
                        doc.layout.margins = preset.margins;
                        status_hint.set("已应用纸张与布局设置".into());
                    },
                    on_toggle_ruler: move |_| show_ruler.set(!show_ruler()),
                    on_reset_zoom: move |_| { fit_width.set(false); zoom.set(100); },
                    on_editor_command,
                    on_clipboard_action: move |action: String| {
                        if action == "paste" {
                            #[cfg(feature = "desktop")]
                            {
                                if super::platform::clipboard::has_image() {
                                    let _ = document::eval("window.InfiniteToolbarClipboard?.pasteImage();");
                                } else if let Some(text) = super::platform::clipboard::read_text() {
                                    if let Ok(value) = serde_json::to_string(&text) {
                                        let _ = document::eval(&format!("window.InfiniteToolbarClipboard?.insertText({value});"));
                                    }
                                } else {
                                    status_hint.set("剪贴板中没有可粘贴的文本".into());
                                }
                            }
                        }
                    },
                }
            }
            div { class: if active_tab() == RibbonTab::File { "document-workspace backstage-workspace" } else { "document-workspace" },
                super::files::explorer::FileExplorer {
                    state: explorer,
                    hidden: active_tab() == RibbonTab::File,
                    source,
                    editor_mode: editor_mode(),
                    current_file: current_location().map(|location| location.path().to_path_buf()),
                    has_package: document.read().package.is_some(),
                    busy: busy(),
                    on_open: move |path| {
                        #[cfg(feature = "desktop")]
                        open_dropped_paths(vec![path]);
                        #[cfg(not(feature = "desktop"))]
                        let _ = path;
                    },
                }
            if active_tab() == RibbonTab::File {
                FileBackstage {
                    file_name: title_name.clone(),
                    current_file: current_location().map(|location| location.path().display().to_string()),
                    status_hint: status_hint(),
                    export_pending: export_pending(),
                    has_location: current_location().is_some(),
                    dialog_style_b: dialog_style_b(),
                    theme: theme_settings.clone(),
                    default_note_kind: global_note_kind(),
                    on_default_note_kind_change: move |kind: NoteKind| {
                        #[cfg(feature = "desktop")]
                        {
                            if let Err(error) = crate::settings::save_note_default(kind) {
                                status_hint.set(format!("保存注释设置失败：{error}"));
                                return;
                            }
                            global_note_kind.set(kind);
                        }
                        #[cfg(not(feature = "desktop"))]
                        spawn(async move {
                            let value = kind.as_str();
                            let script = format!("localStorage.setItem('infinite-editor.default-note-kind', '{value}'); return true;");
                            match document::eval(&script).join::<bool>().await {
                                Ok(true) => global_note_kind.set(kind),
                                _ => status_hint.set("保存注释设置失败，请检查浏览器存储权限".into()),
                            }
                        });
                    },
                    on_dialog_style_change: move |style_b| {
                        #[cfg(feature = "desktop")]
                        if let Err(error) = crate::settings::save(style_b) {
                            status_hint.set(format!("保存设置失败：{error}"));
                            return;
                        }
                        dialog_style_b.set(style_b);
                        #[cfg(feature = "desktop")]
                        let script = if style_b {
                            "document.body.classList.add('dialog-style-b');"
                        } else {
                            "document.body.classList.remove('dialog-style-b');"
                        };
                        #[cfg(not(feature = "desktop"))]
                        let script = if style_b {
                            "try { localStorage.setItem('infinite-editor.dialog-style', 'b'); } catch (_) {} document.body.classList.add('dialog-style-b');"
                        } else {
                            "try { localStorage.setItem('infinite-editor.dialog-style', 'a'); } catch (_) {} document.body.classList.remove('dialog-style-b');"
                        };
                        let _ = document::eval(script);
                    },
                    on_theme_change: move |next: ThemeSettings| {
                        if next == theme() { return; }
                        #[cfg(feature = "desktop")]
                        if let Err(error) = crate::settings::save_theme(&next) {
                            status_hint.set(format!("保存主题设置失败：{error}"));
                            return;
                        }
                        #[cfg(not(feature = "desktop"))]
                        if let Ok(value) = serde_json::to_string(&next) {
                            if let Ok(literal) = serde_json::to_string(&value) {
                                let script = format!("try {{ localStorage.setItem('infinite-editor.theme', {literal}); }} catch (_) {{}}");
                                let _ = document::eval(&script);
                            }
                        }
                        theme.set(next);
                    },
                    on_back: move |_| active_tab.set(RibbonTab::Home),
                    on_new: move |package| navigate.call(TabAction::New { package }),
                    on_folder: move |_| {
                        active_tab.set(RibbonTab::Home);
                        let mut explorer = explorer;
                        explorer.panel.set(Some(super::files::explorer::SidebarPanel::Files));
                        super::files::explorer::choose_folder(explorer);
                    },
                    on_open: move |_| open_document(),
                    on_import: move |_| {
                        #[cfg(feature = "desktop")]
                        {
                            if busy() { return; }
                            browse_pending.set(true);
                            let revision = document_revision();
                            spawn(async move {
                                let Some(path) = browse_import_dialog().await else {
                                    browse_pending.set(false);
                                    return;
                                };
                                browse_pending.set(false);
                                if document_revision() == revision {
                                    navigate.call(TabAction::File(crate::import::StartupDocument::Import(path)));
                                }
                            });
                        }
                        #[cfg(not(feature = "desktop"))]
                        status_hint.set("当前平台暂不支持系统文件对话框".into());
                    },
                    on_save: save_current,
                    on_save_as: move |target| {
                        if busy() { return; }
                        save_pending.set(true);
                        spawn(async move {
                            handle_save_as_document(tabs, document_revision(), document, resources, current_location, status_hint, Some(target), saved_document).await;
                            save_pending.set(false);
                        });
                    },
                    on_export: move |target| {
                        if busy() { return; }
                        if let Err(error) = apply_edits(tabs, document, resources) { status_hint.set(error); return; }
                        handle_export_document(document_revision(), target, super::files::actions::document_file_name(&document.read(), current_location().as_ref()), document, global_note_kind(), resources, status_hint, export_pending);
                    },
                }
            } else {
                DocumentTabBar {
                    tabs, name: title_name.clone(), entry: document.read().package.as_ref().map(|p| p.document.clone()), location: current_location(), dirty: document_dirty(), busy: busy(),
                    on_member: move |key| navigate.call(TabAction::Member(key)),
                    on_close_member: move |key| navigate.call(TabAction::CloseMember(key)),
                    on_select: move |id| navigate.call(TabAction::Select(id)),
                    on_close: move |id| navigate.call(TabAction::Close(id)),
                }
                if let Some(member) = selected_member.as_ref() {
                    MemberEditor { key: "{member.owner}-{member.path}", member: member.clone(), tabs, saving: save_pending() || auto_save_start_pending() }
                } else {
                {rsx! { EditorSurface {
                    key: "{document_revision}",
                    split_ratio,
                    default_note_kind: current_layout.notes.resolve(global_note_kind()),
                    editor_mode: editor_mode(),
                    markdown_preview_open: markdown_preview_open(),
                    document,
                    source,
                    resources,
                    document_revision,
                    editor_revision,
                    on_mount_result: move |(mode, revision, ok): (EditorMode, u64, bool)| {
                        if revision != document_revision() || mode != editor_mode() { return; }
                        #[cfg(feature = "desktop")]
                        if let Some(request) = startup_request.write().take() {
                            match request {
                                Ok(Some(request)) => navigate.call(TabAction::File(request)),
                                Err(error) => status_hint.set(error),
                                _ => {}
                            }
                        }
                        if let Some((source, target, expected)) = mode_switch_pending() {
                            if target == mode && expected == revision {
                                mode_switch_pending.set(None);
                                if !ok {
                                    let _ = document::eval("window.InfiniteMarkdownEditor?.cancelModeSwitch();");
                                    editor_mode.set(source);
                                    status_hint.set("目标编辑器加载失败，已恢复原编辑模式，正文已保留".to_string());
                                }
                            }
                        }
                    },
                    on_markdown_change: move |payload: String| {
                        let Ok(change) = serde_json::from_str::<MarkdownChangeEnvelope>(&payload) else {
                            return;
                        };
                        if change.document_revision != document_revision()
                            || change.edit_revision <= editor_revision()
                        {
                            return;
                        }
                        if let Some(settings) = change.page_furniture {
                            if settings.validate(&document.read().layout.margins).is_ok() {
                                document.write().layout.page_furniture = settings;
                            }
                        }
                        let should_refresh_wysiwyg = document.read().markdown != change.markdown && editor_mode() == EditorMode::Wysiwyg
                            && matches!(change.origin.as_deref(), Some("undo" | "redo" | "plugin" | "history"));
                        let markdown = change.markdown;
                        let refresh_markdown = should_refresh_wysiwyg.then(|| markdown.clone());
                        document.write().markdown = markdown;
                        editor_revision.set(change.edit_revision);
                        if let Some(markdown) = refresh_markdown {
                            prosemirror::set_document(
                                markdown,
                                change.document_revision,
                                change.edit_revision,
                                change.selection.map(|selection| {
                                    (selection.anchor, selection.head)
                                }),
                            );
                        }
                    },
                    on_clipboard_paste: move |payload: String| {
                        #[cfg(feature = "desktop")]
                        if let Ok(request) = serde_json::from_str::<ClipboardPasteRequest>(&payload) {
                            match super::platform::clipboard::read_png() {
                                Ok(data_url) => {
                                    let configured_root = document.read().layout.resources.root.clone();
                                    let resource_root = if configured_root.is_empty() {
                                        document.write().layout.resources.root =
                                            "document.assets".to_string();
                                        "document.assets".to_string()
                                    } else {
                                        configured_root
                                    };
                                    let path = format!(
                                        "{}/pasted-image-{}-{}.png",
                                        resource_root.trim_end_matches('/'),
                                        std::process::id(),
                                        request.request_id,
                                    );
                                    let revision = document_revision();
                                    spawn(async move {
                                        let script_path = serde_json::to_string(&path)
                                            .unwrap_or_else(|_| "\"\"".into());
                                        let script = format!(
                                            "return window.InfiniteMarkdownEditor?.completeClipboardImagePaste({}, {}) ?? false;",
                                            request.request_id,
                                            script_path,
                                        );
                                        if matches!(
                                            document::eval(&script).join::<bool>().await,
                                            Ok(true)
                                        ) && revision == document_revision() {
                                            resources.write().insert(path, data_url);
                                        }
                                    });
                                }
                                Err(error) => status_hint.set(error),
                            }
                        }
                        #[cfg(not(feature = "desktop"))]
                        let _ = payload;
                    },
                    on_page_status_change: move |payload: String| {
                        let Ok(next) = serde_json::from_str::<PageStatus>(&payload) else {
                            return;
                        };
                        let current = next.current.max(1).min(next.total.max(1));
                        let total = next.total.max(1);
                        let previous = page_status.read();
                        if previous.current != current || previous.total != total {
                            drop(previous);
                            page_status.set(PageStatus { current, total });
                        }
                    },
                    on_selection_status_change: move |payload: String| {
                        statistics.update_selection(&payload);
                    },
                    paper_mode: paper.mode,
                    custom_width_mm: paper.width_mm,
                    custom_height_mm: paper.height_mm,
                    orientation: paper.orientation,
                    margins: margins.clone(),
                    show_ruler: show_ruler(),
                    on_left_margin_change: move |value| { document.write().layout.margins.left_mm = value },
                    on_right_margin_change: move |value| { document.write().layout.margins.right_mm = value },
                } } }
                }
                }
            }
            UnsavedChangesDialog {
                visible: confirmation().is_some(),
                saving: save_pending(),
                status: feedback(),
                name: title_name.clone(),
                action: confirmation().unwrap_or(UnsavedAction::CloseTab),
                on_cancel: move |_| confirmation.set(None),
                on_discard: move |_| {
                    if let Some(action) = confirmation() {
                        #[cfg(feature = "desktop")]
                        if let Ok(path) = crate::storage::history::path(current_location.peek().as_ref(), tabs.peek().active, true) {
                            if let Err(error) = crate::storage::history::remove(&path) {
                                status_hint.set(format!("草稿清理失败：{error}"));
                            }
                        }
                        finish_close(action);
                    }
                },
                on_save: move |_| {
                    let Some(action) = confirmation() else { return; };
                    if save_pending() { return; }
                    save_pending.set(true);
                    feedback.set(String::new());
                    let revision = document_revision();
                    spawn(async move {
                        let saved = save_document_now(tabs, revision, document, resources, current_location, status_hint, saved_document).await;
                        let synced = saved && sync_document_from_editor(revision, document, status_hint).await;
                        save_pending.set(false);
                        if synced && *document.peek() == *saved_document.peek() && !tabs.peek().members.dirty(tabs.peek().active) {
                            finish_close(action);
                        } else if synced {
                            feedback.set("保存期间文档有新修改，请再次保存或取消。".into());
                        } else {
                            feedback.set(status_hint.peek().clone());
                        }
                    });
                },
            }
            OpenDocumentDialog {
                visible: open_dialog_visible(),
                path_input: open_path_input(),
                browse_pending: browse_pending(),
                open_pending: transaction_pending(),
                on_close: move |_| {
                    open_dialog_visible.set(false);
                },
                on_path_input: move |value| open_path_input.set(value),
                on_browse: move |_| {
                    #[cfg(feature = "desktop")]
                    {
                        browse_pending.set(true);
                        spawn(async move {
                            if let Some(path) = browse_document_dialog().await {
                                open_path_input.set(path.display().to_string());
                            }
                            browse_pending.set(false);
                        });
                    }

                    #[cfg(not(feature = "desktop"))]
                    {
                        let mut status_hint = status_hint;
                        status_hint.set("当前平台暂不支持系统文件对话框".to_string());
                    }
                },
                on_confirm: move |_| {
                    #[cfg(feature = "desktop")]
                    {
                        let path = open_path_input();
                        if path.trim().is_empty() { return; }
                        open_dialog_visible.set(false);
                        open_dropped_paths(vec![path.trim().into()]);
                    }
                    #[cfg(not(feature = "desktop"))]
                    status_hint.set("当前平台暂不支持系统文件对话框".into());
                },
            }
            WarningAlert {
                message: warning_alert(),
                on_close: move |_| warning_alert.set(None),
            }
            if let Some(member) = selected_member.as_ref() {
                footer { class: "status-bar", span { class: "status-state", role: "status", "{status_hint}" } span { "{member.path}" } }
            } else { StatusBar {
                zoom,
                fit_width,
                view, on_view, seamless: paper.mode == crate::document::PaperMode::Seamless,
                status_hint: status_hint(),
                word_count: word_count(),
                selection_active: selection_active(),
                selected_word_count: selected_word_count(),
                current_page: page_status.read().current,
                total_pages: page_status.read().total,
            } }
        }
    }
}
