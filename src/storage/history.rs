//! Private, bounded document history. The document always remains authoritative.
use super::{atomic_write, DocumentLocation, ResourceBundle};
use flate2::{read::GzDecoder, write::GzEncoder, Compression};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};

pub const MEMBER: &str = ".infinite/history-v1.bin";
pub const SIGNATURE: &[u8] = b"InfiniteHistory-v1\n";

pub fn portable(data: &str) -> Result<Vec<u8>, String> {
    if (data.len() + SIGNATURE.len()) as u64 > MAX {
        return Err("导出的历史记录超过 64 MiB".into());
    }
    Ok([SIGNATURE, data.as_bytes()].concat())
}
const MAX: u64 = 64 * 1024 * 1024;
const QUOTA: u64 = 2 * 1024 * 1024 * 1024;
const RETAIN: Duration = Duration::from_secs(30 * 86400);

#[derive(Serialize, Deserialize)]
pub struct Archive {
    pub data: String,
    #[serde(default)]
    pub resources: ResourceBundle,
}

fn root() -> Result<PathBuf, String> {
    Ok(crate::settings::path()?.with_file_name("history"))
}

fn canonical_path(path: &Path) -> PathBuf {
    if let Ok(resolved) = path.canonicalize() {
        return resolved;
    }
    if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        if let Ok(resolved_parent) = parent.canonicalize() {
            return resolved_parent.join(name);
        }
    }
    path.to_path_buf()
}

fn key(location: Option<&DocumentLocation>, tab: u64) -> String {
    if let Some(file) = location {
        let path = canonical_path(file.path());
        format!("{:x}", Sha256::digest(path.as_os_str().as_encoded_bytes()))
    } else {
        format!("untitled-{}-{tab}", std::process::id())
    }
}

fn path_in(dir: &Path, location: Option<&DocumentLocation>, tab: u64, draft: bool) -> PathBuf {
    dir.join(key(location, tab))
        .with_extension(if draft { "draft" } else { "history" })
}

pub fn path(location: Option<&DocumentLocation>, tab: u64, draft: bool) -> Result<PathBuf, String> {
    Ok(path_in(&root()?, location, tab, draft))
}

fn prune(dir: &Path, keep: &Path) -> Result<(), String> {
    let mut entries = Vec::new();
    let mut size = 0;
    for file in fs::read_dir(dir).map_err(|e| e.to_string())?.flatten() {
        let path = file.path();
        if !matches!(
            path.extension().and_then(|s| s.to_str()),
            Some("draft" | "history")
        ) {
            continue;
        }
        let Ok(info) = file.metadata() else { continue };
        let Ok(modified) = info.modified() else {
            continue;
        };
        size += info.len();
        if path != keep {
            entries.push((modified, path, info.len()));
        }
    }
    entries.sort_unstable();
    for (time, path, bytes) in entries {
        if size <= QUOTA && time.elapsed().unwrap_or_default() < RETAIN {
            break;
        }
        fs::remove_file(path).map_err(|e| e.to_string())?;
        size -= bytes;
    }
    Ok(())
}

pub fn write(path: &Path, data: &str, resources: Option<&ResourceBundle>) -> Result<(), String> {
    let dir = path.parent().ok_or("无效的历史目录")?;
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(dir).map_err(|e| e.to_string())?;
    #[derive(Serialize)]
    struct Record<'a> {
        data: &'a str,
        resources: &'a ResourceBundle,
    }
    let bytes = serde_json::to_vec(&Record {
        data,
        resources: resources.unwrap_or(&ResourceBundle::default()),
    })
    .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX {
        return Err("单份历史超过 64 MiB".into());
    }
    let mut encoder = GzEncoder::new(Vec::new(), Compression::fast());
    encoder.write_all(&bytes).map_err(|e| e.to_string())?;
    atomic_write(path, &encoder.finish().map_err(|e| e.to_string())?)?;
    prune(dir, path)
}

pub fn read(path: &Path) -> Result<Option<Archive>, String> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.to_string()),
    };
    if file
        .metadata()
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|age| age >= RETAIN)
    {
        return Ok(None);
    }
    let mut bytes = Vec::new();
    GzDecoder::new(file)
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX {
        return Err("历史文件过大".into());
    }
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|e| e.to_string())
}

pub fn remove(path: &Path) -> Result<(), String> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

fn rename_in(dir: &Path, old: &DocumentLocation, next: &DocumentLocation) -> Result<(), String> {
    for draft in [false, true] {
        let from = path_in(dir, Some(old), 0, draft);
        let to = path_in(dir, Some(next), 0, draft);
        if from != to && from.exists() {
            super::replace_file(&from, &to)?;
        }
    }
    Ok(())
}

pub fn rename(old: &DocumentLocation, next: &DocumentLocation) -> Result<(), String> {
    rename_in(&root()?, old, next)
}

pub fn orphan_drafts() -> Vec<PathBuf> {
    let Ok(dir) = root().and_then(|dir| fs::read_dir(dir).map_err(|e| e.to_string())) else {
        return vec![];
    };
    let mut paths: Vec<_> = dir
        .flatten()
        .map(|f| f.path())
        .filter(|p| {
            p.file_name().and_then(|s| s.to_str()).is_some_and(|name| {
                name.starts_with("untitled-")
                    && name.ends_with(".draft")
                    && !name.starts_with(&format!("untitled-{}-", std::process::id()))
            })
        })
        .collect();
    paths.sort_by_key(|p| std::cmp::Reverse(p.metadata().and_then(|m| m.modified()).ok()));
    paths
}

pub fn embedded(location: &DocumentLocation) -> Option<String> {
    let DocumentLocation::Package { package_path } = location else {
        return None;
    };
    let mut archive = zip::ZipArchive::new(fs::File::open(package_path).ok()?).ok()?;
    let mut file = archive.by_name(MEMBER).ok()?;
    if file.size() > MAX {
        return None;
    }
    let mut data = String::new();
    file.read_to_string(&mut data).ok()?;
    data.strip_prefix(std::str::from_utf8(SIGNATURE).ok()?)
        .map(str::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_roundtrip_corruption_and_clear() {
        let dir = std::env::temp_dir().join(format!("infinite-history-{}", std::process::id()));
        let path = dir.join("a.draft");
        let mut resources = ResourceBundle::default();
        resources.insert("a.png".into(), "data:image/png;base64,AA==".into());
        write(&path, "中文😀", Some(&resources)).unwrap();
        let restored = read(&path).unwrap().unwrap();
        assert_eq!(restored.data, "中文😀");
        assert_eq!(restored.resources, resources);
        fs::write(&path, b"broken").unwrap();
        assert!(read(&path).is_err());
        remove(&path).unwrap();
        assert!(read(&path).unwrap().is_none());
        fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn portable_copy_does_not_leak_history_on_normal_save() {
        use crate::document::ProjectDocument;
        use crate::storage::{open_document, save_document, save_package};
        let dir = std::env::temp_dir().join(format!("infinite-portable-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join("shared.ipkg");
        let mut document = ProjectDocument::new_package("正文".into());
        document
            .package_contents_mut()
            .unwrap()
            .files
            .insert(MEMBER.into(), portable("私密历史").unwrap().into());
        save_package(&path, &document, None, None, None).unwrap();
        let loaded = open_document(&path).unwrap();
        assert_eq!(embedded(&loaded.location).as_deref(), Some("私密历史"));
        assert!(!loaded
            .document
            .package_contents()
            .unwrap()
            .files
            .contains_key(MEMBER));
        save_document(&loaded.location, &loaded.document, &loaded.resources).unwrap();
        assert!(embedded(&loaded.location).is_none());
        assert_eq!(open_document(&path).unwrap().document.markdown, "正文");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rename_migrates_history_and_draft_even_through_symlinked_parent() {
        use crate::document::ProjectDocument;
        use crate::storage::{rename_document, save_document};

        let dir = std::env::temp_dir().join(format!(
            "infinite-history-rename-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let real_dir = dir.join("real");
        let history_dir = dir.join("history");
        fs::create_dir_all(&real_dir).unwrap();
        fs::create_dir_all(&history_dir).unwrap();

        #[cfg(unix)]
        let access_dir = {
            let link_dir = dir.join("link");
            std::os::unix::fs::symlink(&real_dir, &link_dir).unwrap();
            link_dir
        };
        #[cfg(not(unix))]
        let access_dir = real_dir.clone();

        // Package (.ipkg) rename through symlinked parent directory.
        let old_pkg = DocumentLocation::Package {
            package_path: access_dir.join("original.ipkg"),
        };
        let doc = ProjectDocument::new_package("# 包正文".into());
        save_document(&old_pkg, &doc, &ResourceBundle::default()).unwrap();
        let old_history = path_in(&history_dir, Some(&old_pkg), 0, false);
        let old_draft = path_in(&history_dir, Some(&old_pkg), 0, true);
        write(&old_history, "已保存历史-pkg", None).unwrap();
        write(&old_draft, "未保存草稿-pkg", None).unwrap();

        let next_pkg = rename_document(&old_pkg, "renamed.ipkg").unwrap();
        rename_in(&history_dir, &old_pkg, &next_pkg).unwrap();
        let next_history = path_in(&history_dir, Some(&next_pkg), 0, false);
        let next_draft = path_in(&history_dir, Some(&next_pkg), 0, true);
        assert_eq!(read(&next_history).unwrap().unwrap().data, "已保存历史-pkg");
        assert_eq!(read(&next_draft).unwrap().unwrap().data, "未保存草稿-pkg");
        assert!(!old_history.exists());
        assert!(!old_draft.exists());

        // Loose (.md) rename through symlinked parent directory.
        let old_md = DocumentLocation::Loose {
            markdown_path: access_dir.join("notes.md"),
        };
        let loose_doc = ProjectDocument::new("# 散装正文".into());
        save_document(&old_md, &loose_doc, &ResourceBundle::default()).unwrap();
        let old_md_history = path_in(&history_dir, Some(&old_md), 0, false);
        let old_md_draft = path_in(&history_dir, Some(&old_md), 0, true);
        write(&old_md_history, "已保存历史-md", None).unwrap();
        write(&old_md_draft, "未保存草稿-md", None).unwrap();

        let next_md = rename_document(&old_md, "renamed.md").unwrap();
        rename_in(&history_dir, &old_md, &next_md).unwrap();
        let next_md_history = path_in(&history_dir, Some(&next_md), 0, false);
        let next_md_draft = path_in(&history_dir, Some(&next_md), 0, true);
        assert_eq!(
            read(&next_md_history).unwrap().unwrap().data,
            "已保存历史-md"
        );
        assert_eq!(
            read(&next_md_draft).unwrap().unwrap().data,
            "未保存草稿-md"
        );
        assert!(!old_md_history.exists());
        assert!(!old_md_draft.exists());

        fs::remove_dir_all(dir).unwrap();
    }
}
