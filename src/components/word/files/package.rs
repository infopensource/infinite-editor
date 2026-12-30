use crate::document::package::{
    file_version, list_files, read_file, PackageWorkspace as FileWorkspace,
};
use crate::document::{ProjectDocument, ResourceBundle};
use crate::storage::DocumentLocation;
use base64::Engine as _;
use dioxus::prelude::*;
use serde_json::{json, Value};

#[derive(Clone, Copy)]
pub(crate) struct PackageSession {
    pub document: Signal<ProjectDocument>,
    pub resources: Signal<ResourceBundle>,
    pub location: Signal<Option<DocumentLocation>>,
    pub revision: Signal<u64>,
    pub editor_revision: Signal<u64>,
    pub status: Signal<String>,
}

pub(crate) fn execute(mut state: PackageSession, message: &Value) -> Result<Value, String> {
    let action = message["action"].as_str().ok_or("包内操作无效")?;
    if state.document.peek().package.is_none() {
        return if action == "status" {
            Ok(json!({ "available": false }))
        } else {
            Err("当前是独立 Markdown 文件，没有文档包".into())
        };
    }
    let id = format!("document-{}", *state.revision.peek());
    if action == "status" {
        return Ok(
            json!({ "available": true, "id": id, "name": state.location.peek().as_ref().map(|l| l.path().file_name().unwrap_or_default().to_string_lossy().into_owned()).unwrap_or("未保存文档包".into()), "document": state.document.peek().package_contents()?.document, "layout": state.document.peek().package_contents()?.layout }),
        );
    }
    if message["package"].as_str() != Some(&id) {
        return Err("文档包已切换，请重新读取".into());
    }
    // The snapshot is attached by the trusted host, never accepted from guest arguments.
    let snapshot = &message["snapshot"];
    if snapshot["documentRevision"].as_u64() != Some(*state.revision.peek()) {
        return Err("文档会话已切换".into());
    }
    let edit = snapshot["editRevision"].as_u64().ok_or("文档版本无效")?;
    if edit < *state.editor_revision.peek() {
        return Err("文档快照已过期".into());
    }
    if let Some(markdown) = snapshot["markdown"].as_str() {
        if state.document.peek().markdown != markdown {
            state.document.write().markdown = markdown.into();
            state.editor_revision.set(edit);
        }
    }
    let path = message["path"].as_str().ok_or("包内路径无效")?;
    if action == "list" {
        return Ok(
            json!({ "files": list_files(&state.document.peek(), &state.resources.peek(), path)? }),
        );
    }
    if action == "read" {
        let bytes = read_file(&state.document.peek(), &state.resources.peek(), path)?;
        let offset = message["offset"].as_u64().ok_or("读取偏移无效")? as usize;
        let length = message["length"]
            .as_u64()
            .filter(|n| (1..=16000).contains(n))
            .ok_or("读取长度无效")? as usize;
        let encoding = message["encoding"].as_str().ok_or("文件编码无效")?;
        let (content, total) = read_chunk(&bytes, encoding, offset, length)?;
        return Ok(
            json!({ "path": path, "encoding": message["encoding"], "content": content, "offset": offset, "total": total, "version": file_version(&bytes) }),
        );
    }
    if !matches!(action, "write" | "delete") {
        return Err("未知包内操作".into());
    }
    // Only mutations need an owned snapshot. In particular, listing a package
    // must not duplicate every embedded image/font data URL.
    let mut document = state.document.peek().clone();
    let mut resources = state.resources.peek().clone();
    let mut workspace = FileWorkspace {
        document: &mut document,
        resources: &mut resources,
    };
    // The plugin adapter routes body edits through the editor's review/history API.
    // Other Rust consumers can use FileWorkspace::write for the body directly.
    if path == "manifest.toml" {
        return Err("请在包内文件标签中编辑清单".into());
    }
    if path == workspace.document.package_contents()?.document {
        return Err("正文请使用 document.propose 修改，以保留审阅和撤销历史".into());
    }
    if action == "delete" {
        workspace.remove(
            path,
            message["expected"].as_str().ok_or("删除文件必须提供版本")?,
        )?;
    } else {
        let source = message["content"]
            .as_str()
            .filter(|s| s.len() <= 256000)
            .ok_or("文件内容无效或过大")?;
        let bytes = match message["encoding"].as_str() {
            Some("base64") => base64::engine::general_purpose::STANDARD
                .decode(source)
                .map_err(|_| "Base64 内容无效")?,
            Some("utf8") => source.as_bytes().to_vec(),
            Some("theme-json") => {
                let package = workspace.document.package_contents()?;
                if path != package.layout || source.len() as u64 > crate::document::MAX_THEME_BYTES
                {
                    return Err("主题只能应用于布局入口，且不能超过 16 KiB".into());
                }
                let theme: crate::document::CustomPaperTheme = serde_json::from_str(source)
                    .map_err(|error| format!("主题格式无效：{error}"))?;
                let mut layout = workspace.document.layout.clone();
                theme.apply(&mut layout)?;
                crate::storage::layout_text(package, &layout)?.into_bytes()
            }
            _ => return Err("文件编码无效".into()),
        };
        let expected = match message.get("expected") {
            Some(Value::Null) => None,
            Some(Value::String(version)) => Some(version.as_str()),
            _ => return Err("文件版本无效".into()),
        };
        workspace.write(path, bytes, expected)?;
    }
    state.document.set(document);
    state.resources.set(resources);
    state
        .status
        .set("包内文件已更新，保存文档后写入磁盘".into());
    Ok(json!({ "applied": true, "path": path, "deleted": action == "delete", "saved": false }))
}

fn read_chunk(
    bytes: &[u8],
    encoding: &str,
    offset: usize,
    length: usize,
) -> Result<(String, usize), String> {
    match encoding {
        "base64" => {
            if offset > bytes.len() {
                return Err("读取偏移超出文件".into());
            }
            Ok((
                base64::engine::general_purpose::STANDARD
                    .encode(&bytes[offset..offset.saturating_add(length).min(bytes.len())]),
                bytes.len(),
            ))
        }
        "utf8" => {
            let source =
                std::str::from_utf8(bytes).map_err(|_| "二进制文件请使用 base64 编码读取")?;
            // Package UTF-8 ranges count Unicode scalar values, unlike the
            // editor/files API's UTF-16 offsets. Preserve that SDK contract
            // without allocating a Vec<char> for the whole file.
            let total = source.chars().count();
            if offset > total {
                return Err("读取偏移超出文件".into());
            }
            Ok((source.chars().skip(offset).take(length).collect(), total))
        }
        _ => Err("文件编码无效".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_write_checks_layout_version_and_preserves_content() {
        fn app() -> Element {
            let state = PackageSession {
                document: use_signal(|| ProjectDocument::new_package("原文".into())),
                resources: use_signal(ResourceBundle::default),
                location: use_signal(|| None),
                revision: use_signal(|| 7),
                editor_revision: use_signal(|| 3),
                status: use_signal(String::new),
            };
            let path = state
                .document
                .peek()
                .package_contents()
                .unwrap()
                .layout
                .clone();
            let mut request = json!({
                "action":"read", "package":"document-7", "path":path, "encoding":"utf8",
                "offset":0, "length":1, "snapshot":{"documentRevision":7,"editRevision":3}
            });
            request["expected"] = execute(state, &request).unwrap()["version"].clone();
            request["action"] = json!("write");
            request["encoding"] = json!("theme-json");
            let mut theme = json!({"version":1,"name":"示例","id":"sample","style":{"margins_mm":[25,20,25,90]}});
            request["content"] = json!(theme.to_string());
            assert!(execute(state, &request).is_err());
            theme["style"]["margins_mm"][3] = json!(35);
            request["content"] = json!(theme.to_string());
            assert_eq!(execute(state, &request).unwrap()["applied"], true);
            assert!(execute(state, &request).is_err());
            let doc = state.document.peek();
            assert_eq!(doc.markdown, "原文");
            assert_eq!(doc.layout.margins.left_mm, 35.0);
            assert_eq!(doc.layout.margins.right_mm, 20.0);
            assert_eq!(doc.layout.custom_paper_theme.as_ref().unwrap().name, "示例");
            rsx! {}
        }
        VirtualDom::new(app).rebuild_in_place();
    }

    #[test]
    fn standalone_sessions_do_not_expose_or_create_a_package() {
        fn app() -> Element {
            let state = PackageSession {
                document: use_signal(|| ProjectDocument::new("原文".into())),
                resources: use_signal(ResourceBundle::default),
                location: use_signal(|| {
                    Some(DocumentLocation::Loose {
                        markdown_path: std::path::PathBuf::from("notes.md"),
                    })
                }),
                revision: use_signal(|| 7),
                editor_revision: use_signal(|| 3),
                status: use_signal(String::new),
            };
            assert_eq!(
                execute(state, &json!({ "action": "status" })).unwrap(),
                json!({ "available": false })
            );
            for action in ["list", "read", "write", "delete"] {
                let request = json!({ "action": action, "package": "document-7", "path": "notes.txt", "content": "修改", "encoding": "utf8", "expected": null,
                    "snapshot": { "documentRevision": 7, "editRevision": 4, "markdown": "不应写入" } });
                assert!(execute(state, &request).is_err());
            }
            assert!(state.document.peek().package.is_none());
            assert_eq!(state.document.peek().markdown, "原文");
            assert_eq!(*state.editor_revision.peek(), 3);
            rsx! {}
        }
        VirtualDom::new(app).rebuild_in_place();
    }

    #[test]
    fn queries_preserve_package_state_and_reject_stale_sessions() {
        fn app() -> Element {
            let state = PackageSession {
                document: use_signal(|| {
                    let mut document = ProjectDocument::new_package("原文".into());
                    document.package_contents_mut().unwrap().files.insert(
                        "notes/a.txt".into(),
                        std::sync::Arc::new("甲😀乙".as_bytes().to_vec()),
                    );
                    document
                }),
                resources: use_signal(|| {
                    let mut resources = ResourceBundle::default();
                    resources.insert("image.png".into(), "data:image/png;base64,AQID".into());
                    resources
                }),
                location: use_signal(|| None),
                revision: use_signal(|| 7),
                editor_revision: use_signal(|| 3),
                status: use_signal(String::new),
            };
            let original = state.document.peek().clone();
            let resources = state.resources.peek().clone();
            let mut request = json!({
                "action": "read", "package": "document-7", "path": "notes/a.txt",
                "encoding": "utf8", "offset": 1, "length": 1,
                "snapshot": { "documentRevision": 7, "editRevision": 3, "markdown": "原文" }
            });
            let reply = execute(state, &request).unwrap();
            assert_eq!(reply["content"], "😀");
            assert_eq!(reply["total"], 3);
            request["action"] = json!("list");
            request["path"] = json!("notes");
            assert_eq!(
                execute(state, &request).unwrap()["files"]
                    .as_array()
                    .unwrap()
                    .len(),
                1
            );
            assert_eq!(*state.document.peek(), original);
            assert_eq!(*state.resources.peek(), resources);
            assert_eq!(*state.editor_revision.peek(), 3);

            request["snapshot"]["editRevision"] = json!(2);
            request["snapshot"]["markdown"] = json!("过期正文");
            assert!(execute(state, &request).is_err());
            request["snapshot"]["editRevision"] = json!(3);
            request["package"] = json!("document-6");
            assert!(execute(state, &request).is_err());
            assert_eq!(*state.document.peek(), original);
            rsx! {}
        }
        VirtualDom::new(app).rebuild_in_place();
    }

    #[test]
    fn package_chunks_preserve_unicode_scalar_offsets_and_boundaries() {
        let bytes = "甲😀e\u{301}乙".as_bytes();
        assert_eq!(read_chunk(bytes, "utf8", 1, 2).unwrap(), ("😀e".into(), 5));
        assert_eq!(
            read_chunk(bytes, "utf8", 3, 10).unwrap(),
            ("\u{301}乙".into(), 5)
        );
        assert_eq!(read_chunk(bytes, "utf8", 5, 1).unwrap(), (String::new(), 5));
        assert!(read_chunk(bytes, "utf8", 6, 1).is_err());
        assert!(read_chunk(bytes, "utf8", usize::MAX, 1).is_err());
    }

    #[test]
    fn binary_chunks_use_byte_offsets_and_reject_invalid_text() {
        assert_eq!(
            read_chunk(&[0, 255, 4], "base64", 1, 16000).unwrap(),
            ("/wQ=".into(), 3)
        );
        assert_eq!(
            read_chunk(&[0, 255, 4], "base64", 3, 1).unwrap(),
            (String::new(), 3)
        );
        assert!(read_chunk(&[0, 255, 4], "utf8", 0, 1).is_err());
        assert!(read_chunk(&[0], "base64", usize::MAX, 1).is_err());
        assert!(read_chunk(&[], "unknown", 0, 1).is_err());
    }
}
