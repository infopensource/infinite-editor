use super::super::platform::javascript::eval_reply;
use crate::document::{ProjectDocument, ResourceBundle};
use dioxus::prelude::*;
use dioxus_primitives::dialog::{DialogContent, DialogRoot, DialogTitle};
use sha2::{Digest, Sha256};

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum InsertKind {
    Image,
    Formula,
    Citation,
    CodeBlock,
}

#[derive(Clone)]
struct LocalImage {
    display_name: String,
    name: String,
    data_url: String,
}

fn local_image(name: &str, bytes: &[u8]) -> Result<LocalImage, String> {
    let mime = crate::storage::resource_mime(std::path::Path::new(name))
        .filter(|mime| {
            matches!(
                *mime,
                "image/png" | "image/jpeg" | "image/webp" | "image/gif"
            )
        })
        .ok_or("请选择 PNG、JPEG、WebP 或 GIF 图片")?;
    let extension = if mime == "image/jpeg" {
        "jpg"
    } else {
        &mime[6..]
    };
    let digest = format!("{:x}", Sha256::digest(bytes));
    Ok(LocalImage {
        display_name: name.to_owned(),
        name: format!("image-{}.{}", &digest[..20], extension),
        data_url: crate::storage::encode_data_url(mime, bytes),
    })
}

fn image_address(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.contains(['<', '>', '\n', '\r']) {
        return Err("请输入图片网址或文档内的相对路径".into());
    }
    if let Ok(url) = url::Url::parse(value) {
        if !matches!(url.scheme(), "https" | "http") {
            return Err("网络图片请使用 HTTPS 或 HTTP 地址".into());
        }
        return Ok(url.to_string());
    }
    if value.starts_with(['/', '\\']) || value.contains(':') {
        return Err("本机图片请通过“选择文件”添加".into());
    }
    Ok(value.replace('\\', "/").replace(' ', "%20"))
}

#[component]
pub(crate) fn InsertDialog(
    kind: InsertKind,
    document: Signal<ProjectDocument>,
    resources: Signal<ResourceBundle>,
    revision: Signal<u64>,
    default_note_kind: crate::document::NoteKind,
    on_close: EventHandler<()>,
) -> Element {
    match kind {
        InsertKind::Image | InsertKind::Formula => rsx! {
            MediaDialog { kind, document, resources, revision, on_close }
        },
        InsertKind::Citation | InsertKind::CodeBlock => rsx! {
            super::text_insert::TextInsertDialog { kind, revision, default_note_kind, on_close }
        },
    }
}

#[component]
fn MediaDialog(
    kind: InsertKind,
    mut document: Signal<ProjectDocument>,
    mut resources: Signal<ResourceBundle>,
    revision: Signal<u64>,
    on_close: EventHandler<()>,
) -> Element {
    let image = kind == InsertKind::Image;
    let mut text = use_signal(String::new);
    let mut address_preview = use_signal(String::new);
    let mut alt = use_signal(String::new);
    let mut block = use_signal(|| false);
    let mut file_key = use_signal(|| 0u32);
    let mut local = use_signal(|| None::<LocalImage>);
    let mut busy = use_signal(|| false);
    let mut decoded = use_signal(|| false);
    let mut error = use_signal(String::new);
    let initial_revision = use_hook(move || *revision.peek());
    let preview = if let Some(file) = local.read().as_ref() {
        Some(file.data_url.clone())
    } else if image {
        image_address(&address_preview.read()).ok().and_then(|src| {
            resources
                .read()
                .get(&src.replace("%20", " "))
                .map(str::to_owned)
                .or_else(|| {
                    (src.starts_with("https://") || src.starts_with("http://")).then_some(src)
                })
        })
    } else {
        None
    };
    let submit = move |_| {
        if busy() || revision() != initial_revision {
            return;
        }
        let mut attachment = None;
        let payload = if image {
            let src = if let Some(file) = local() {
                if !decoded() {
                    error.set("请选择可正常预览的图片".into());
                    return;
                }
                let mut root = document.read().layout.resources.root.clone();
                if root.is_empty() {
                    root = "document.assets".into();
                }
                let path = format!("{}/{}", root.trim_end_matches('/'), file.name);
                if document
                    .read()
                    .package
                    .as_ref()
                    .is_some_and(|package| package.files.contains_key(&path))
                    || resources
                        .read()
                        .get(&path)
                        .is_some_and(|data| data != file.data_url)
                {
                    error.set("文档中已存在同名资源".into());
                    return;
                }
                attachment = Some((root, path.clone(), file.data_url));
                path.replace(' ', "%20")
            } else {
                match image_address(&text.read()) {
                    Ok(src) => src,
                    Err(message) => {
                        error.set(message);
                        return;
                    }
                }
            };
            serde_json::json!({
                "src": src, "alt": alt(),
                "dataUrl": attachment.as_ref().map(|(_, _, data)| data),
            })
        } else {
            let value = text().trim().to_string();
            if value.is_empty()
                || value.contains("$$")
                || value.starts_with('$')
                || value.ends_with('$')
                || (!block() && value.contains('\n'))
            {
                error.set("请输入不带两侧 $ 的 LaTeX，多行内容请勾选“独立公式”".into());
                return;
            }
            serde_json::json!({ "value": value, "block": block() })
        };
        busy.set(true);
        spawn(async move {
            let script = format!(
                "return window.InfiniteMarkdownEditor.insertMedia({payload}, {initial_revision});"
            );
            let result = eval_reply::<bool>(&script).await;
            busy.set(false);
            if revision() != initial_revision {
                return;
            }
            if !matches!(result, Ok(true)) {
                error.set("请完成当前输入，再尝试插入".into());
                return;
            }
            if let Some((root, path, data)) = attachment {
                document.write().layout.resources.root = root;
                resources.write().insert(path, data);
            }
            on_close.call(());
        });
    };
    rsx! {
        DialogRoot { open: true, class: "editor-progress-backdrop",
            on_open_change: move |open: bool| { if !open && !busy() { on_close.call(()); } },
            DialogContent { class: "dialog-card insert-media-dialog",
                header { class: "dialog-header",
                    DialogTitle { if image { "插入图片" } else { "插入公式" } }
                }
                div { class: "dialog-body",
                    if image {
                        label { class: "image-file-picker",
                            span { class: "dialog-btn", "选择文件" }
                            span { class: "image-file-name",
                                if let Some(file) = local.read().as_ref() {
                                    "{file.display_name}"
                                } else {
                                    "PNG、JPEG、WebP 或 GIF，最大 8 MiB"
                                }
                            }
                            input { key: "{file_key}", aria_label: "选择本地图片", r#type: "file", accept: "image/png,image/jpeg,image/webp,image/gif",
                                disabled: busy(),
                                onchange: move |event| {
                                    let Some(file) = event.files().into_iter().next() else { return; };
                                    local.set(None);
                                    text.set(String::new());
                                    address_preview.set(String::new());
                                    decoded.set(false);
                                    error.set(String::new());
                                    if file.size() > 8 * 1024 * 1024 {
                                        error.set("图片不能超过 8 MiB".into());
                                        return;
                                    }
                                    busy.set(true);
                                    spawn(async move {
                                        let result = file.read_bytes().await.map_err(|e| e.to_string())
                                            .and_then(|bytes| local_image(&file.name(), &bytes));
                                        match result {
                                            Ok(file) => local.set(Some(file)),
                                            Err(message) => error.set(message),
                                        }
                                        busy.set(false);
                                    });
                                },
                            }
                        }
                        label { class: "dialog-label", "或输入图片地址",
                            input { class: "dialog-input", r#type: "text", value: text(), disabled: busy(),
                                placeholder: "https://… 或文档资源路径",
                                onchange: move |event| address_preview.set(event.value()),
                                oninput: move |event| {
                                    if text.read().is_empty() { file_key += 1; }
                                    local.set(None);
                                    address_preview.set(String::new());
                                    text.set(event.value());
                                    error.set(String::new());
                                },
                            }
                        }
                        label { class: "dialog-label", "替代文字",
                            input { class: "dialog-input", value: alt(), disabled: busy(),
                                oninput: move |event| alt.set(event.value()),
                            }
                        }
                        if let Some(src) = preview {
                            img { class: "insert-preview", src, alt: alt(), referrerpolicy: "no-referrer",
                                onload: move |_| { decoded.set(true); error.set(String::new()); },
                                onerror: move |_| { decoded.set(false); error.set("图片预览失败，请检查文件或地址".into()); }
                            }
                        }
                    } else {
                        label { class: "dialog-label", "LaTeX",
                            textarea { class: "dialog-input", disabled: busy(), rows: 4, placeholder: "例如 E = mc^2", value: text(),
                                oninput: move |event| { text.set(event.value()); error.set(String::new()); },
                            }
                        }
                        label { class: "dialog-label",
                            input { r#type: "checkbox", checked: block(), disabled: busy(),
                                onchange: move |event| { block.set(event.checked()); error.set(String::new()); }
                            }
                            "独立公式"
                        }
                    }
                    if !error.read().is_empty() { p { role: "alert", "{error}" } }
                }
                footer { class: "dialog-footer",
                    button { class: "dialog-btn", disabled: busy(), onclick: move |_| on_close.call(()), "取消" }
                    button { class: "dialog-btn primary", disabled: busy() || (local.read().is_some() && !decoded()),
                        onclick: submit, "插入"
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn image_paths_keep_links_portable() {
        assert_eq!(image_address(" figure 1.png ").unwrap(), "figure%201.png");
        assert_eq!(
            image_address("https://example.org/a b.jpg").unwrap(),
            "https://example.org/a%20b.jpg"
        );
        for invalid in [
            "",
            "/tmp/a.png",
            "C:\\a.png",
            "file:///tmp/a.png",
            "javascript:alert(1)",
            "a\nb",
        ] {
            assert!(image_address(invalid).is_err(), "{invalid}");
        }
    }

    #[test]
    fn image_resource_names_depend_on_content() {
        let first = local_image("one.png", &[1, 2]).unwrap();
        assert_eq!(first.name, local_image("two.png", &[1, 2]).unwrap().name);
        assert_ne!(first.name, local_image("one.png", &[1, 3]).unwrap().name);
        assert!(local_image("unsupported.svg", &[]).is_err());
    }
}
