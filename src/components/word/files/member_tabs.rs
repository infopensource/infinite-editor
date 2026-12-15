//! A package member is identified by its owning document tab and relative path.
use super::package::PackageSession;
use super::tabs::DocumentTabs;
use crate::document::package::{file_version, read_file, PackageWorkspace};
use crate::document::{ProjectDocument, ResourceBundle};
use dioxus::prelude::*;
use std::sync::Arc;

#[derive(Clone, PartialEq, Eq)]
pub(crate) struct MemberKey {
    pub owner: u64,
    pub path: String,
}

pub(crate) struct Edit {
    original: Arc<Vec<u8>>,
    text: String,
    hex: bool,
}

fn hex_bytes(text: &str) -> Result<Vec<u8>, String> {
    let mut digits = text.bytes().filter(|b| !b.is_ascii_whitespace());
    let mut bytes = Vec::new();
    while let Some(high) = digits.next() {
        let low = digits.next().ok_or("每个字节需要两位十六进制数字")?;
        let value = |b: u8| {
            (b as char)
                .to_digit(16)
                .ok_or("请输入十六进制数字 0–9、A–F")
        };
        bytes.push((value(high)? * 16 + value(low)?) as u8);
    }
    Ok(bytes)
}

fn hex_text(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut text = String::with_capacity(bytes.len() * 3);
    for (index, byte) in bytes.iter().enumerate() {
        if index > 0 {
            text.push(if index % 16 == 0 { '\n' } else { ' ' });
        }
        write!(text, "{byte:02X}").unwrap();
    }
    text
}

pub(crate) struct Member {
    pub key: MemberKey,
    pub edit: Option<Edit>,
    pub error: Option<String>,
}

#[derive(Default)]
pub(crate) struct MemberTabs {
    pub open: Vec<Member>,
    pub selected: Option<MemberKey>,
}

impl MemberTabs {
    pub fn select(&mut self, key: MemberKey) {
        if !self.open.iter().any(|tab| tab.key == key) {
            self.open.push(Member {
                key: key.clone(),
                edit: None,
                error: None,
            });
        }
        self.selected = Some(key);
    }

    pub fn dirty(&self, owner: u64) -> bool {
        self.open
            .iter()
            .any(|tab| tab.key.owner == owner && tab.edit.is_some())
    }

    pub fn remove_owner(&mut self, owner: u64) {
        self.open.retain(|tab| tab.key.owner != owner);
        if self.selected.as_ref().is_some_and(|key| key.owner == owner) {
            self.selected = None;
        }
    }

    pub fn apply(
        &mut self,
        key: &MemberKey,
        document: &mut ProjectDocument,
        resources: &mut ResourceBundle,
    ) -> Result<(), String> {
        let Some(tab) = self.open.iter_mut().find(|t| t.key == *key) else {
            return Ok(());
        };
        let Some(edit) = &tab.edit else {
            return Ok(());
        };
        let bytes = if edit.hex {
            hex_bytes(&edit.text)
        } else {
            Ok(edit.text.as_bytes().to_vec())
        };
        match bytes.and_then(|bytes| {
            if bytes == *edit.original {
                return Ok(());
            }
            (PackageWorkspace {
                document,
                resources,
            })
            .write(&key.path, bytes, Some(&file_version(&edit.original)))
            .map(|_| ())
        }) {
            Ok(_) => {
                tab.edit = None;
                tab.error = None;
                if key.path == "manifest.toml" {
                    let body = &document.package_contents()?.document;
                    self.open.retain(|tab| tab.key.owner != key.owner || tab.key.path != *body || tab.edit.is_some());
                }
                Ok(())
            }
            Err(error) => {
                let message = format!("{}：{error}", key.path);
                tab.error = Some(message.clone());
                Err(message)
            }
        }
    }

    pub fn apply_owner(
        &mut self,
        owner: u64,
        document: &mut ProjectDocument,
        resources: &mut ResourceBundle,
    ) -> Result<(), String> {
        let keys = self
            .open
            .iter()
            .filter(|tab| tab.key.owner == owner && tab.edit.is_some())
            .map(|tab| tab.key.clone())
            .collect::<Vec<_>>();
        for key in keys {
            self.apply(&key, document, resources)?;
        }
        Ok(())
    }
}

pub(crate) fn apply_edits(
    mut tabs: Signal<DocumentTabs>,
    mut document: Signal<ProjectDocument>,
    mut resources: Signal<ResourceBundle>,
) -> Result<(), String> {
    let owner = tabs.peek().active;
    if !tabs.peek().members.dirty(owner) {
        return Ok(());
    }
    tabs.write()
        .members
        .apply_owner(owner, &mut document.write(), &mut resources.write())
}

#[component]
pub(crate) fn MemberEditor(
    member: MemberKey,
    mut tabs: Signal<DocumentTabs>,
    saving: bool,
) -> Element {
    let state = use_context::<PackageSession>();
    let path = member.path.clone();
    let file = use_memo(move || read_file(&state.document.read(), &state.resources.read(), &path));
    let mut show_hex = use_signal(|| false);
    let book = tabs.read();
    let Some(tab) = book.members.open.iter().find(|t| t.key == member) else {
        return rsx! {};
    };
    let file = file.read();
    let original = tab
        .edit
        .as_ref()
        .map(|e| e.original.clone())
        .or_else(|| file.as_ref().ok().cloned());
    let draft = tab.edit.as_ref().map(|e| e.text.as_str());
    let hex = show_hex() || tab.edit.as_ref().is_some_and(|edit| edit.hex);
    let edit_key = member.clone();
    let discard_key = member.clone();
    rsx! {
        main { class: "package-member-surface", "data-member-path": member.path.clone(),
            if let Some(bytes) = original {
                if hex || std::str::from_utf8(&bytes).is_ok_and(|t| !t.contains('\0')) {
                    textarea { class: "package-text-editor", aria_label: "编辑 {member.path}", spellcheck: false, readonly: saving,
                        value: draft.map(str::to_string).unwrap_or_else(|| if hex { hex_text(&bytes) } else { String::from_utf8_lossy(&bytes).into_owned() }),
                        onmounted: move |event| async move { let _ = event.data().set_focus(true).await; },
                        oninput: { let bytes = bytes.clone(); move |event| {
                            let text = event.value();
                            if let Some(tab) = tabs.write().members.open.iter_mut().find(|t| t.key == edit_key) {
                                tab.edit = (hex || text.as_bytes() != bytes.as_slice()).then(|| Edit { original: bytes.clone(), text, hex });
                                tab.error = None;
                            }
                        } }
                    }
                } else {
                    div { class: "member-binary-tools",
                        span { "{bytes.len()} 字节" }
                        button { r#type: "button", onclick: move |_| show_hex.set(true), "编辑十六进制" }
                    }
                    if let Some(mime) = crate::storage::resource_mime(std::path::Path::new(&member.path)).filter(|mime| matches!(*mime, "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif")) {
                        img { src: crate::storage::encode_data_url(mime, &bytes), alt: member.path.clone() }
                    }
                }
            } else if let Err(error) = &*file { p { role: "alert", "{error}" } }
            if let Some(error) = &tab.error {
                div { class: "member-error", role: "alert", "{error}"
                    button { r#type: "button", onclick: move |_| {
                        if let Some(tab) = tabs.write().members.open.iter_mut().find(|t| t.key == discard_key) { tab.edit = None; tab.error = None; }
                    }, "放弃此文件的草稿" }
                }
            }
        }
    }
}
