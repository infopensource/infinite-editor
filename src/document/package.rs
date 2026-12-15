//! Reusable in-memory workspace API. UI, plugins and importers share these operations.
//! Mutations mark the owning document dirty; storage commits the workspace on Save.
use super::{ProjectDocument, ResourceBundle};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::path::Path;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FileInfo {
    pub path: String,
    pub bytes: usize,
    pub directory: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

pub fn file_version(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// No Dioxus, AI or filesystem dependency in the interface. Paths are relative
/// to the package root; callers own permissions, review and persistence.
pub struct PackageWorkspace<'a> {
    pub document: &'a mut ProjectDocument,
    pub resources: &'a mut ResourceBundle,
}

/// Enumerate metadata without decoding every embedded image/font on each UI update.
pub fn list_files(
    document: &ProjectDocument,
    resources: &ResourceBundle,
    prefix: &str,
) -> Result<Vec<FileInfo>, String> {
    if !prefix.is_empty() {
        crate::storage::validate_package_path(prefix)?;
    }
    let prefix = if prefix.is_empty() {
        String::new()
    } else {
        format!("{}/", prefix.trim_end_matches('/'))
    };
    let mut sizes = crate::storage::package_entries(document, &ResourceBundle::default())?
        .into_iter()
        .map(|(path, bytes)| (path, bytes.len()))
        .collect::<std::collections::BTreeMap<_, _>>();
    for (path, data) in resources.entries() {
        if let Some((_, encoded)) = data.split_once(',') {
            sizes.insert(
                path.clone(),
                (encoded.len() / 4 * 3)
                    .saturating_sub(encoded.chars().rev().take_while(|c| *c == '=').count()),
            );
        }
    }
    Ok(sizes
        .into_iter()
        .filter(|(path, _)| path.starts_with(&prefix))
        .map(|(path, bytes)| FileInfo {
            directory: path.ends_with('/'),
            path,
            bytes,
            version: None,
        })
        .collect())
}

pub fn read_file(
    document: &ProjectDocument,
    resources: &ResourceBundle,
    path: &str,
) -> Result<Arc<Vec<u8>>, String> {
    let package = document.package_contents()?;
    crate::storage::validate_package_path(path)?;
    if path != "manifest.toml" && path != package.document && path != package.layout {
        if let Some(data) = resources.get(path) {
            return Ok(Arc::new(crate::storage::decode_data_url(data)?));
        }
        return package
            .files
            .get(path)
            .cloned()
            .ok_or("包内文件不存在".into());
    }
    crate::storage::package_entries(document, &ResourceBundle::default())?
        .remove(path)
        .ok_or("包内文件不存在".into())
}

impl PackageWorkspace<'_> {
    pub fn list(&self, prefix: &str) -> Result<Vec<FileInfo>, String> {
        list_files(self.document, self.resources, prefix)
    }
    pub fn read(&self, path: &str) -> Result<Arc<Vec<u8>>, String> {
        read_file(self.document, self.resources, path)
    }

    /// expected=None creates a new file; overwrites require the current SHA-256.
    pub fn write(
        &mut self,
        path: &str,
        bytes: Vec<u8>,
        expected: Option<&str>,
    ) -> Result<String, String> {
        crate::storage::validate_package_path(path)?;
        if path.ends_with('/') && !bytes.is_empty() {
            return Err("目录条目不能包含文件内容".into());
        }
        let entries = crate::storage::package_entries(self.document, &ResourceBundle::default())?;
        let actual = if entries.contains_key(path) || self.resources.get(path).is_some() {
            Some(file_version(&self.read(path)?))
        } else {
            None
        };
        if actual.as_deref() != expected {
            return Err("包内文件已改变，请重新读取后修改；新建文件需要空版本".into());
        }
        let target = path.trim_end_matches('/');
        for name in entries.keys().chain(self.resources.entries().keys()) {
            let existing = name.trim_end_matches('/');
            if name != path
                && (existing == target
                    || (!name.ends_with('/') && path.starts_with(&format!("{existing}/")))
                    || (!path.ends_with('/') && name.starts_with(&format!("{target}/"))))
            {
                return Err("文件路径与已有文件或目录冲突".into());
            }
        }
        let mut next = self.document.clone();
        let package = next.package_contents()?;
        let mut resources = self.resources.clone();
        if path == "manifest.toml" {
            crate::storage::edit_manifest(
                &mut next,
                &mut resources,
                String::from_utf8(bytes).map_err(|_| "清单必须是 UTF-8")?,
            )?;
        } else if path == package.document {
            next.markdown = String::from_utf8(bytes).map_err(|_| "正文必须是 UTF-8 文本")?;
        } else if path == package.layout {
            let mut layout: super::LayoutDocument =
                toml::from_str(std::str::from_utf8(&bytes).map_err(|_| "布局必须是 UTF-8")?)
                    .map_err(|error| format!("布局无效：{error}"))?;
            layout.validate_and_normalize()?;
            next.layout = layout;
            next.package_contents_mut()?.layout_source = Some(Arc::new(
                String::from_utf8(bytes).map_err(|_| "布局必须是 UTF-8")?,
            ));
        } else {
            resources.remove(path);
            if let Some(mime) =
                crate::storage::resource_mime(Path::new(path)).filter(|_| !path.ends_with('/'))
            {
                resources.insert(path.into(), crate::storage::encode_data_url(mime, &bytes));
            }
            next.package_contents_mut()?
                .files
                .insert(path.into(), Arc::new(bytes));
        }
        crate::storage::package_entries(&next, &resources)?;
        let package = next.package_contents_mut()?;
        package.revision = package.revision.wrapping_add(1);
        *self.document = next;
        *self.resources = resources;
        Ok(file_version(&self.read(path)?))
    }

    /// Import as copies, never overwrite existing entries. Commit the whole batch together.
    pub fn import_files(
        &mut self,
        prefix: &str,
        files: Vec<(String, Vec<u8>)>,
    ) -> Result<Vec<String>, String> {
        self.document.package_contents()?;
        if !prefix.is_empty() {
            crate::storage::validate_package_path(prefix)?;
        }
        let prefix = if prefix.is_empty() {
            String::new()
        } else {
            format!("{}/", prefix.trim_end_matches('/'))
        };
        let mut document = self.document.clone();
        let mut resources = self.resources.clone();
        let mut workspace = PackageWorkspace {
            document: &mut document,
            resources: &mut resources,
        };
        let mut imported = Vec::new();
        for (name, bytes) in files {
            crate::storage::validate_package_path(&name)?;
            let original = format!("{prefix}{name}");
            let mut path = original.clone();
            let directory = name.ends_with('/');
            let entries = workspace.list("")?;
            let occupied = |path: &str| {
                entries.iter().any(|entry| {
                    entry.path.trim_end_matches('/') == path.trim_end_matches('/')
                        || (!directory && entry.path.starts_with(&format!("{path}/")))
                })
            };
            if directory && entries.iter().any(|entry| entry.path == path) {
                continue;
            }
            let mut index = 1;
            while occupied(&path) {
                let source = Path::new(original.trim_end_matches('/'));
                let stem = source.file_stem().unwrap_or_default().to_string_lossy();
                let extension = source
                    .extension()
                    .map(|e| format!(".{}", e.to_string_lossy()))
                    .unwrap_or_default();
                let name = if directory {
                    format!(
                        "{} ({index})/",
                        source.file_name().unwrap_or_default().to_string_lossy()
                    )
                } else {
                    format!("{stem} ({index}){extension}")
                };
                path = source
                    .parent()
                    .unwrap_or_else(|| Path::new(""))
                    .join(name)
                    .to_string_lossy()
                    .replace('\\', "/");
                index += 1;
            }
            workspace.write(&path, bytes, None)?;
            imported.push(path);
        }
        *self.document = document;
        *self.resources = resources;
        Ok(imported)
    }

    pub fn remove(&mut self, path: &str, expected: &str) -> Result<(), String> {
        let package = self.document.package_contents()?;
        crate::storage::validate_package_path(path)?;
        if path == "manifest.toml" || path == package.document || path == package.layout {
            return Err("不能删除清单、正文或布局入口".into());
        }
        if file_version(&self.read(path)?) != expected {
            return Err("包内文件已改变，请重新读取后删除".into());
        }
        self.document.package_contents_mut()?.files.remove(path);
        self.resources.remove(path);
        let package = self.document.package_contents_mut()?;
        package.revision = package.revision.wrapping_add(1);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn standalone_markdown_has_no_package_and_rejects_all_package_operations() {
        let mut document = ProjectDocument::new("# Standalone".into());
        let before = document.clone();
        let mut resources = ResourceBundle::default();
        resources.insert("cover.png".into(), "data:image/png;base64,AQID".into());
        let original_resources = resources.clone();
        let mut workspace = PackageWorkspace {
            document: &mut document,
            resources: &mut resources,
        };
        assert!(workspace.document.package.is_none());
        assert!(workspace.list("").is_err());
        assert!(workspace.read("manifest.toml").is_err());
        assert!(workspace.read("document.md").is_err());
        assert!(workspace.read("cover.png").is_err());
        assert!(workspace.write("notes.txt", vec![], None).is_err());
        assert!(workspace.import_files("", vec![]).is_err());
        assert!(workspace
            .import_files("", vec![("notes.txt".into(), vec![])])
            .is_err());
        assert!(workspace
            .remove("cover.png", &file_version(&[1, 2, 3]))
            .is_err());
        assert_eq!(*workspace.document, before);
        assert_eq!(*workspace.resources, original_resources);
    }

    #[test]
    fn imports_preserve_names_binary_data_and_existing_entries_atomically() {
        let mut document = ProjectDocument::new_package("正文".into());
        let mut resources = ResourceBundle::default();
        let mut workspace = PackageWorkspace {
            document: &mut document,
            resources: &mut resources,
        };
        workspace.write("notes/", vec![], None).unwrap();
        workspace
            .write("notes/guide.md", b"original".to_vec(), None)
            .unwrap();
        let paths = workspace
            .import_files(
                "notes/",
                vec![
                    ("guide.md".into(), b"copy".to_vec()),
                    ("guide.md".into(), b"second copy".to_vec()),
                    ("image.png".into(), vec![0, 255, 3]),
                ],
            )
            .unwrap();
        assert_eq!(
            paths,
            [
                "notes/guide (1).md",
                "notes/guide (2).md",
                "notes/image.png"
            ]
        );
        assert_eq!(&**workspace.read("notes/guide.md").unwrap(), b"original");
        assert_eq!(&**workspace.read("notes/image.png").unwrap(), &[0, 255, 3]);
        assert!(workspace.resources.get("notes/image.png").is_some());
        let before = workspace.document.clone();
        let before_resources = workspace.resources.clone();
        assert!(workspace
            .import_files(
                "",
                vec![
                    ("valid.txt".into(), b"valid".to_vec()),
                    ("../escape.txt".into(), vec![]),
                ]
            )
            .is_err());
        assert_eq!(*workspace.document, before);
        assert_eq!(*workspace.resources, before_resources);
        assert!(workspace.write("notes", vec![], None).is_err());
        assert!(workspace.write("notes/guide.md/", vec![], None).is_err());
        assert!(workspace
            .write("notes/guide.md/child.txt", vec![], None)
            .is_err());
        assert!(workspace
            .write("manifest.toml/child.txt", vec![], None)
            .is_err());
        workspace.write("empty.png/", vec![], None).unwrap();
        assert!(workspace.resources.get("empty.png/").is_none());
    }

    #[test]
    fn created_folders_and_imported_files_survive_package_save_and_reopen() {
        let directory =
            std::env::temp_dir().join(format!("infinite-package-tree-{}", std::process::id()));
        std::fs::create_dir_all(&directory).unwrap();
        let path = directory.join("workspace.ipkg");
        let mut document = ProjectDocument::new_package("正文".into());
        let mut resources = ResourceBundle::default();
        let mut workspace = PackageWorkspace {
            document: &mut document,
            resources: &mut resources,
        };
        workspace.write("empty/", vec![], None).unwrap();
        workspace
            .import_files(
                "",
                vec![
                    ("notes/readme.md".into(), "说明".as_bytes().to_vec()),
                    ("cover.png".into(), vec![1, 2, 255]),
                ],
            )
            .unwrap();
        crate::storage::save_package(&path, &document, Some(&resources), None, None).unwrap();
        let loaded = crate::storage::open_document(&path).unwrap();
        assert!(loaded
            .document
            .package_contents()
            .unwrap()
            .files
            .contains_key("empty/"));
        assert_eq!(
            &**read_file(&loaded.document, &loaded.resources, "notes/readme.md").unwrap(),
            "说明".as_bytes()
        );
        assert_eq!(
            &**read_file(&loaded.document, &loaded.resources, "cover.png").unwrap(),
            &[1, 2, 255]
        );
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn removing_a_resource_that_only_exists_in_memory_marks_the_document_dirty() {
        let mut document = ProjectDocument::new_package("![cover](cover.png)".into());
        let saved = document.clone();
        let mut resources = ResourceBundle::default();
        resources.insert("cover.png".into(), "data:image/png;base64,AQID".into());
        let mut workspace = PackageWorkspace {
            document: &mut document,
            resources: &mut resources,
        };
        let version = file_version(&workspace.read("cover.png").unwrap());
        workspace.remove("cover.png", &version).unwrap();
        assert_ne!(*workspace.document, saved);
        assert!(workspace.resources.get("cover.png").is_none());
    }
    #[test]
    fn workspace_crud_is_reusable_and_preserves_integrity() {
        let mut document = ProjectDocument::new_package("正文".into());
        let mut resources = ResourceBundle::default();
        let mut workspace = PackageWorkspace {
            document: &mut document,
            resources: &mut resources,
        };
        let version = workspace
            .write("notes/guide.txt", b"hello".to_vec(), None)
            .unwrap();
        assert_eq!(&**workspace.read("notes/guide.txt").unwrap(), b"hello");
        assert!(workspace
            .write("notes/guide.txt", b"conflict".to_vec(), None)
            .is_err());
        let new_version = workspace
            .write("notes/guide.txt", b"updated".to_vec(), Some(&version))
            .unwrap();
        assert!(workspace.remove("notes/guide.txt", &version).is_err());
        assert!(workspace
            .write("notes/guide.txt/child", vec![], None)
            .is_err());
        let binary = workspace
            .write("data/raw.bin", vec![0, 255, 3], None)
            .unwrap();
        assert_eq!(&**workspace.read("data/raw.bin").unwrap(), &[0, 255, 3]);
        assert_eq!(workspace.list("data").unwrap().len(), 1);
        assert!(workspace.write("../escape", vec![], None).is_err());
        let main = workspace
            .document
            .package_contents()
            .unwrap()
            .document
            .clone();
        let main_version = file_version(&workspace.read(&main).unwrap());
        workspace
            .write(&main, "修改正文".as_bytes().to_vec(), Some(&main_version))
            .unwrap();
        assert_eq!(workspace.document.markdown, "修改正文");
        assert!(workspace
            .remove(&main, &file_version(&workspace.read(&main).unwrap()))
            .is_err());
        let layout = workspace
            .document
            .package_contents()
            .unwrap()
            .layout
            .clone();
        let before = workspace.document.clone();
        let layout_version = file_version(&workspace.read(&layout).unwrap());
        assert!(workspace
            .write(&layout, b"broken = [".to_vec(), Some(&layout_version))
            .is_err());
        assert_eq!(*workspace.document, before);
        workspace.remove("notes/guide.txt", &new_version).unwrap();
        workspace.remove("data/raw.bin", &binary).unwrap();
        assert_eq!(workspace.list("").unwrap().len(), 3);
    }
}
