//! The mounted editor uses live signals. Inactive tabs own their document state.
use super::actions::document_file_name;
use super::explorer::FileIcon;
use super::member_tabs::{MemberKey, MemberTabs};
use crate::document::{ProjectDocument, ResourceBundle};
use crate::engine::EditorMode;
use crate::storage::DocumentLocation;
use dioxus::prelude::*;

pub(crate) struct Draft {
    pub document: ProjectDocument,
    pub saved: ProjectDocument,
    pub resources: ResourceBundle,
    pub location: Option<DocumentLocation>,
    mode: EditorMode,
    preview: bool,
    pub auto_save_error: Option<String>,
}

impl Draft {
    pub fn new(document: ProjectDocument) -> Self {
        Self {
            saved: document.clone(),
            document,
            resources: ResourceBundle::default(),
            location: None,
            mode: EditorMode::Wysiwyg,
            preview: true,
            auto_save_error: None,
        }
    }

    #[cfg(feature = "desktop")]
    pub fn from_file(
        request: crate::import::StartupDocument,
    ) -> Result<(Self, String, Option<String>), String> {
        use crate::{import::StartupDocument, storage};
        match request {
            StartupDocument::Open(path) => {
                let loaded = storage::open_document(&path)?;
                let mut message = format!("已打开 {}", super::actions::file_name_or(&path, "文档"));
                let mut warning = None;
                for issue in loaded.warnings {
                    if issue == storage::STALE_LAYOUT_WARNING {
                        warning = Some(issue);
                    } else {
                        message.push_str(&format!("；{issue}"));
                    }
                }
                let mut draft = Self::new(loaded.document);
                draft.resources = loaded.resources;
                draft.location = Some(loaded.location);
                Ok((draft, message, warning))
            }
            StartupDocument::Import(path) => {
                let mut draft = Self::new(crate::import::import_document(&path)?);
                draft.saved = ProjectDocument::new(String::new());
                Ok((
                    draft,
                    "已导入为新的 Markdown 文档，请选择保存位置".into(),
                    None,
                ))
            }
        }
    }

    pub fn dirty(&self) -> bool {
        self.document != self.saved
    }
}

#[derive(Clone, Copy)]
pub(crate) struct LiveDraft {
    pub document: Signal<ProjectDocument>,
    pub saved: Signal<ProjectDocument>,
    pub resources: Signal<ResourceBundle>,
    pub location: Signal<Option<DocumentLocation>>,
    pub mode: Signal<EditorMode>,
    pub preview: Signal<bool>,
    pub auto_save_error: Signal<Option<String>>,
}

impl LiveDraft {
    pub fn auto_save_active(self, enabled: bool) -> bool {
        enabled && self.location.read().is_some() && self.auto_save_error.read().is_none()
    }

    fn exchange(mut self, draft: &mut Draft) {
        std::mem::swap(&mut *self.document.write(), &mut draft.document);
        std::mem::swap(&mut *self.saved.write(), &mut draft.saved);
        std::mem::swap(&mut *self.resources.write(), &mut draft.resources);
        std::mem::swap(&mut *self.location.write(), &mut draft.location);
        std::mem::swap(&mut *self.mode.write(), &mut draft.mode);
        std::mem::swap(&mut *self.preview.write(), &mut draft.preview);
        std::mem::swap(
            &mut *self.auto_save_error.write(),
            &mut draft.auto_save_error,
        );
    }
}

#[derive(Default)]
pub(crate) struct DocumentTabs {
    pub active: u64,
    pub members: MemberTabs,
    pub hidden_body: std::collections::BTreeSet<u64>,
    last_id: u64,
    // IDs stay in opening order even when titles or file paths change.
    pub parked: std::collections::BTreeMap<u64, Draft>,
}

impl DocumentTabs {
    pub fn open(&mut self, live: LiveDraft, mut draft: Draft, reuse: bool) {
        self.members.selected = None;
        if reuse {
            self.members.remove_owner(self.active);
        }
        live.exchange(&mut draft);
        if !reuse {
            self.parked.insert(self.active, draft);
        }
        self.last_id += 1;
        self.active = self.last_id;
    }

    pub fn activate(&mut self, id: u64, live: LiveDraft) {
        self.members.selected = None;
        self.hidden_body.remove(&id);
        if let Some(mut next) = self.parked.remove(&id) {
            live.exchange(&mut next);
            self.parked.insert(self.active, next);
            self.active = id;
        }
    }

    pub fn close_active(&mut self, live: LiveDraft) {
        let old = self.active;
        self.members.remove_owner(old);
        self.hidden_body.remove(&old);
        let neighbor = self
            .parked
            .range(old..)
            .next()
            .or_else(|| self.parked.last_key_value());
        if let Some((&id, _)) = neighbor {
            self.activate(id, live);
            self.parked.remove(&old);
        } else {
            self.open(
                live,
                Draft::new(ProjectDocument::new_package(String::new())),
                true,
            );
        }
    }

    #[cfg(feature = "desktop")]
    pub fn parked_at(&self, path: &std::path::Path) -> Option<u64> {
        self.parked.iter().find_map(|(&id, draft)| {
            draft
                .location
                .as_ref()
                .filter(|l| same_file(l.path(), path))
                .map(|_| id)
        })
    }
}

#[cfg(feature = "desktop")]
pub fn same_file(a: &std::path::Path, b: &std::path::Path) -> bool {
    a == b
        || a.canonicalize()
            .is_ok_and(|a| b.canonicalize().is_ok_and(|b| a == b))
}

#[component]
pub(crate) fn DocumentTabBar(
    tabs: Signal<DocumentTabs>,
    name: String,
    entry: Option<String>,
    location: Option<DocumentLocation>,
    dirty: bool,
    busy: bool,
    on_member: EventHandler<MemberKey>,
    on_close_member: EventHandler<MemberKey>,
    on_select: EventHandler<u64>,
    on_close: EventHandler<u64>,
) -> Element {
    let tabs = tabs.read();
    let active = tabs.active;
    let mut labels = tabs
        .parked
        .iter()
        .map(|(&id, draft)| {
            (
                id,
                document_file_name(&draft.document, draft.location.as_ref()),
                draft.document.package.as_ref().map(|p| p.document.clone()),
                draft.location.as_ref(),
                draft.dirty() || tabs.members.dirty(id),
            )
        })
        .collect::<Vec<_>>();
    labels.push((active, name, entry, location.as_ref(), dirty));
    labels.sort_by_key(|row| row.0);
    let mut counts = std::collections::BTreeMap::new();
    for (_, name, entry, _, _) in &labels {
        *counts
            .entry(
                entry
                    .as_deref()
                    .unwrap_or(name)
                    .rsplit('/')
                    .next()
                    .unwrap()
                    .to_string(),
            )
            .or_insert(0) += 1;
    }
    for member in &tabs.members.open {
        *counts
            .entry(member.key.path.rsplit('/').next().unwrap().to_string())
            .or_insert(0) += 1;
    }
    let labels = labels
        .into_iter()
        .map(|(id, owner, entry, location, dirty)| {
            let path = location
                .map(|l| l.path().display().to_string())
                .unwrap_or_else(|| owner.clone());
            let name = entry
                .as_deref()
                .unwrap_or(&owner)
                .rsplit('/')
                .next()
                .unwrap()
                .to_string();
            let context = (counts[&name] > 1).then(|| {
                if entry.is_some() {
                    format!("{owner} · #{}", id + 1)
                } else {
                    location
                        .and_then(|l| l.path().parent())
                        .map(|p| p.display().to_string())
                        .unwrap_or_else(|| format!("#{}", id + 1))
                }
            });
            let title = entry
                .as_ref()
                .map(|file| format!("{path} / {file}"))
                .unwrap_or(path);
            (id, name, title, owner, dirty, context)
        });
    let selected = tabs.members.selected.clone();
    let scroll_target = (active, selected.clone());
    use_effect(use_reactive!(|(scroll_target)| {
        let _ = scroll_target;
        let _ = document::eval("document.querySelector('.document-tab.active')?.scrollIntoView({block:'nearest',inline:'nearest'});");
    }));
    rsx! {
        nav { class: "document-tabs", aria_label: "已打开的文档",
            for (id, name, title, owner, dirty, context) in labels {
                if !tabs.hidden_body.contains(&id) { div { key: "{id}", class: if active == id && selected.is_none() { "document-tab active" } else { "document-tab" }, "data-tab-id": "{id}",
                    button { class: "document-tab-select", disabled: busy, aria_current: if active == id && selected.is_none() { "page" } else { "false" },
                        title: title.clone(),
                        onclick: move |_| on_select.call(id),
                        FileIcon { name: name.clone() }
                        span { "{name}" if let Some(context) = context { small { class: "document-tab-context", " · {context}" } } }
                        if dirty { small { aria_label: "有未保存修改", "●" } }
                    }
                    button { class: "document-tab-close", disabled: busy, title: "关闭 {name}", aria_label: "关闭 {name}", onclick: move |_| on_close.call(id), "×" }
                }
                }
                for member in tabs.members.open.iter().filter(|tab| tab.key.owner == id) {
                    {
                        let key = member.key.clone();
                        let path = &key.path;
                        let label = path.rsplit('/').next().unwrap_or(path);
                        let context = (counts[label] > 1).then(|| match path.rsplit_once('/') {
                            Some((dir, _)) => format!("{owner}/{dir}"),
                            None => owner.clone(),
                        });
                        let selected = selected.as_ref() == Some(&key);
                        rsx! {
                            div { key: "member-{id}-{path}", class: if selected { "document-tab active" } else { "document-tab" }, "data-member-tab": path.clone(),
                                button { class: "document-tab-select", disabled: busy, aria_current: if selected { "page" } else { "false" }, title: "{owner} / {path}",
                                    onclick: { let key = key.clone(); move |_| on_member.call(key.clone()) },
                                    FileIcon { name: label.to_string() } span { "{label}" if let Some(context) = context { small { class: "document-tab-context", " · {context}" } } }
                                    if member.edit.is_some() { small { aria_label: "有未应用修改", "●" } }
                                }
                                button { class: "document-tab-close", disabled: busy, title: "关闭 {path}", aria_label: "关闭 {path}",
                                    onclick: { let key = key.clone(); move |_| on_close_member.call(key.clone()) }, "×" }
                            }
                        }
                    }
                }
            }
        }
    }
}

#[cfg(all(test, feature = "desktop"))]
mod tests {
    use super::*;
    use crate::{import::StartupDocument, storage};
    use std::path::PathBuf;

    #[test]
    fn opening_and_resuming_files_keeps_paths_drafts_resources_and_saved_versions_together() {
        fn app() -> Element {
            let mut live = LiveDraft {
                document: use_signal(|| ProjectDocument::new(String::new())),
                saved: use_signal(|| ProjectDocument::new(String::new())),
                resources: use_signal(ResourceBundle::default),
                location: use_signal(|| None),
                mode: use_signal(|| EditorMode::Wysiwyg),
                preview: use_signal(|| true),
                auto_save_error: use_signal(|| None),
            };
            let mut tabs = DocumentTabs::default();
            let root = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("examples");
            let md = root.join("official.md");
            let (markdown, _, _) = Draft::from_file(StartupDocument::Open(md.clone())).unwrap();
            assert!(!live.auto_save_active(true));
            live.location.set(markdown.location.clone());
            assert!(live.auto_save_active(true));
            assert!(!live.auto_save_active(false));
            live.auto_save_error.set(Some("写入失败".into()));
            assert!(!live.auto_save_active(true));
            let saved = markdown.saved.clone();
            tabs.open(live, markdown, true);
            assert!(live.auto_save_active(true));
            let md_id = tabs.active;
            live.document.write().markdown.push_str("草稿");
            live.mode.set(EditorMode::MarkdownSource);
            let (package, _, _) =
                Draft::from_file(StartupDocument::Open(root.join("test-document.ipkg"))).unwrap();
            tabs.open(live, package, false);
            let package_id = tabs.active;
            assert!(matches!(
                *live.location.peek(),
                Some(DocumentLocation::Package { .. })
            ));
            assert!(!live.resources.peek().entries().is_empty());
            let package_resources = live.resources.peek().clone();
            assert_eq!(
                tabs.parked_at(&root.join("../examples/official.md")),
                Some(md_id)
            );
            tabs.activate(md_id, live);
            assert_eq!(live.location.peek().as_ref().unwrap().path(), md);
            assert!(live.document.peek().markdown.ends_with("草稿"));
            assert_eq!(*live.saved.peek(), saved);
            assert!(*live.mode.peek() == EditorMode::MarkdownSource);
            assert!(live.document.peek().package.is_none());
            assert_eq!(storage::open_document(&md).unwrap().document, saved);
            tabs.close_active(live);
            assert_eq!(tabs.active, package_id);
            assert_eq!(*live.resources.peek(), package_resources);
            assert!(tabs.parked.is_empty());
            rsx! {}
        }
        VirtualDom::new(app).rebuild_in_place();
    }
}
