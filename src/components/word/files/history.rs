use super::{super::platform::javascript::eval_reply, tabs::LiveDraft};
use crate::{
    document::{PageFurnitureSettings, ProjectDocument},
    storage::{self, history as disk, DocumentLocation},
};
use dioxus::prelude::*;
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Capture {
    head: u64,
    data: String,
    markdown: String,
}

pub async fn capture(tab: u64) -> Result<Option<Capture>, String> {
    eval_reply(&format!(
        "return window.InfiniteMarkdownEditor?.captureHistory({tab});"
    ))
    .await
}

pub fn commit(
    capture: Result<Option<Capture>, String>,
    tab: u64,
    old: Option<&DocumentLocation>,
    location: &DocumentLocation,
    saved: &ProjectDocument,
    mut status: Signal<String>,
) {
    let result = (|| {
        let Some(snapshot) = capture? else {
            return Ok(());
        };
        if snapshot.markdown != saved.markdown {
            return Err("编辑器与保存版本不同".to_string());
        }
        let _ = document::eval(&format!(
            "window.InfiniteMarkdownEditor?.historySaved({tab}, {});",
            snapshot.head
        ));
        disk::write(
            &disk::path(Some(location), tab, false)?,
            &snapshot.data,
            None,
        )?;
        disk::remove(&disk::path(old, tab, true)?)?;
        disk::remove(&disk::path(Some(location), tab, true)?)
    })();
    if let Err(error) = result {
        status.set(format!("正文已保存，历史保存失败：{error}"));
    }
}

#[derive(PartialEq, Default)]
pub struct Initial {
    json: String,
    pub drafts: Vec<std::path::PathBuf>,
    pub warning: Option<String>,
}

// A separate component keeps the archive out of the per-keystroke render.
#[component]
pub fn HistorySeed(initial: Memo<Initial>) -> Element {
    rsx! { input { id: "document-history-seed", r#type: "hidden", "data-history": initial.read().json.clone() } }
}

pub fn initial(location: Option<&DocumentLocation>, tab: u64, doc: &ProjectDocument) -> Initial {
    let mut result = Initial::default();
    let mut saved = None;

    if let Some(file) = location {
        match disk::path(location, tab, false).and_then(|p| disk::read(&p)) {
            Ok(Some(archive)) => saved = Some(archive.data),
            Ok(None) => {
                if let Some(raw) = disk::embedded(file) {
                    // An imported package must not inject arbitrary layout effects.
                    if validate(&raw, doc).is_ok() {
                        saved = Some(raw);
                    } else {
                        result.warning = Some("已忽略无效的包内历史".into());
                    }
                }
            }
            Err(error) => result.warning = Some(format!("历史读取失败：{error}")),
        }
    }
    let mut paths = if location.is_none() && tab == 0 {
        disk::orphan_drafts()
    } else {
        vec![]
    };
    if let Ok(path) = disk::path(location, tab, true) {
        paths.push(path);
    }
    let mut drafts = vec![];
    for path in paths {
        match disk::read(&path) {
            Ok(Some(archive)) => {
                result.drafts.push(path);
                drafts.push(archive.data);
            }
            Err(error) => result.warning = Some(format!("草稿读取失败：{error}")),
            _ => {}
        }
    }
    if !drafts.is_empty() {
        result.warning = Some("发现未保存的草稿，打开「文档历史」可预览和恢复".into());
    }
    if saved.is_some() || !drafts.is_empty() {
        result.json = serde_json::json!({ "saved": saved, "drafts": drafts }).to_string();
    }
    result
}

fn validate(data: &str, doc: &ProjectDocument) -> Result<(), String> {
    #[derive(Deserialize)]
    struct Graph {
        nodes: Vec<Node>,
    }
    #[derive(Deserialize)]
    struct Node {
        furniture: Option<PageFurnitureSettings>,
    }
    let graph: Graph = serde_json::from_str(data).map_err(|e| e.to_string())?;
    for node in graph.nodes {
        if let Some(value) = node.furniture {
            value.validate(&doc.layout.margins)?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Request {
    revision: u64,
    edit: u64,
    action: String,
    data: String,
    index: Option<usize>,
}

pub fn receive(
    value: &str,
    revision: u64,
    edit: u64,
    tab: u64,
    mut live: LiveDraft,
    initial: &Initial,
    mut status: Signal<String>,
) -> Result<(), String> {
    let request: Request = serde_json::from_str(value).map_err(|e| e.to_string())?;
    if request.revision != revision || request.edit != edit {
        return Ok(());
    }
    let location = live.location.peek().clone();
    let draft = disk::path(location.as_ref(), tab, true)?;
    let saved = disk::path(location.as_ref(), tab, false)?;
    match request.action.as_str() {
        "checkpoint" => {
            if location.is_some() && *live.document.peek() == *live.saved.peek() {
                disk::write(&saved, &request.data, None)?;
                disk::remove(&draft)?;
            } else {
                disk::write(&draft, &request.data, Some(&live.resources.peek()))?;
            }
        }
        "resources" => {
            let path = request
                .index
                .and_then(|i| initial.drafts.get(i))
                .ok_or("找不到草稿")?;
            if let Some(archive) = disk::read(path)? {
                let mut resources = live.resources.write();
                for (key, url) in archive.resources.entries() {
                    if resources.get(key).is_none() {
                        resources.insert(key.clone(), url.clone());
                    }
                }
            }
        }
        "clear" => {
            disk::remove(&saved)?;
            disk::remove(&draft)?;
            for path in &initial.drafts {
                disk::remove(path)?;
            }
            status.set("本机文档历史已清除".into());
        }
        "portable" => {
            let mut document = live.document.peek().clone().into_package();
            if document
                .package_contents()?
                .files
                .contains_key(disk::MEMBER)
            {
                return Err("包内历史路径已被其他文件占用".into());
            }
            let resources = live.resources.peek().clone();
            document
                .package_contents_mut()?
                .files
                .insert(disk::MEMBER.into(), disk::portable(&request.data)?.into());
            spawn(async move {
                let Some(file) = rfd::AsyncFileDialog::new()
                    .set_file_name("含历史的副本.ipkg")
                    .save_file()
                    .await
                else {
                    return;
                };
                let path = file.path().with_extension(storage::PACKAGE_EXTENSION);
                if path.exists() {
                    status.set("请选择一个新的副本文件名".into());
                    return;
                }
                let loose = location.as_ref().and_then(|l| match l {
                    DocumentLocation::Loose { markdown_path } => Some(markdown_path.as_path()),
                    _ => None,
                });
                match storage::save_package(&path, &document, Some(&resources), loose, None) {
                    Ok(()) => status.set("已导出含历史的副本".into()),
                    Err(error) => status.set(error),
                }
            });
        }
        "error" => return Err("历史格式异常，已保留当前文档".into()),
        _ => {}
    }
    Ok(())
}
