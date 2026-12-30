#![cfg_attr(not(feature = "desktop"), allow(dead_code))]

#[cfg(feature = "desktop")]
pub(crate) mod history;
use crate::document::{LayoutDocument, PackageContents, ProjectDocument, ResourceBundle};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Seek, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

static TEMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

const PACKAGE_FORMAT: &str = "infinite-editor-package";
const PACKAGE_VERSION: u32 = 1;
pub const PACKAGE_EXTENSION: &str = "ipkg";
const MAX_PACKAGE_FILES: usize = 10_000;
const MAX_PACKAGE_FILE_BYTES: u64 = 128 * 1024 * 1024;
const MAX_PACKAGE_TOTAL_BYTES: u64 = 512 * 1024 * 1024;

pub const STALE_LAYOUT_WARNING: &str =
    "布局文件记录的 Markdown 摘要与当前内容不一致，布局可能来自较早版本";

#[derive(Debug, Clone, PartialEq)]
pub enum DocumentLocation {
    Loose { markdown_path: PathBuf },
    Package { package_path: PathBuf },
}

impl DocumentLocation {
    pub fn path(&self) -> &Path {
        match self {
            Self::Loose { markdown_path } => markdown_path,
            Self::Package { package_path } => package_path,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct LoadedDocument {
    pub document: ProjectDocument,
    pub location: DocumentLocation,
    pub resources: ResourceBundle,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PackageManifest {
    format: String,
    version: u32,
    entry: PackageEntry,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct PackageEntry {
    document: String,
    layout: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    resources: String,
}

pub fn sidecar_path(markdown_path: &Path) -> PathBuf {
    let stem = markdown_path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("document");
    markdown_path.with_file_name(format!("{stem}.layout.toml"))
}

pub fn default_assets_path(markdown_path: &Path) -> PathBuf {
    let stem = markdown_path
        .file_stem()
        .and_then(|value| value.to_str())
        .unwrap_or("document");
    markdown_path.with_file_name(format!("{stem}.assets"))
}

pub fn is_package_path(path: &Path) -> bool {
    path.extension()
        .and_then(|value| value.to_str())
        .is_some_and(|extension| {
            [PACKAGE_EXTENSION, "infdoc", "idoc"]
                .iter()
                .any(|known| extension.eq_ignore_ascii_case(known))
        })
}

pub fn open_document(path: &Path) -> Result<LoadedDocument, String> {
    if is_package_path(path) {
        open_package(path)
    } else {
        open_loose(path)
    }
}

/// Rename in the same directory without changing the document's format.
/// A loose Markdown file keeps its original asset root and gets a matching sidecar.
pub fn rename_document(
    location: &DocumentLocation,
    name: &str,
) -> Result<DocumentLocation, String> {
    let old = location.path();
    if name.is_empty()
        || Path::new(name).file_name().and_then(|n| n.to_str()) != Some(name)
        || name.contains(['/', '\\', ':'])
        || matches!(name, "." | "..")
    {
        return Err("无效的文件名".into());
    }
    let next = old.with_file_name(name);
    if old == next {
        return Ok(location.clone());
    }
    if next.try_exists().map_err(|e| e.to_string())? {
        return Err("同名文件已存在，未覆盖".into());
    }
    match location {
        DocumentLocation::Package { .. } => {
            std::fs::rename(old, &next).map_err(|e| format!("重命名失败：{e}"))?;
            Ok(DocumentLocation::Package { package_path: next })
        }
        DocumentLocation::Loose { .. } => {
            let old_layout = sidecar_path(old);
            let next_layout = sidecar_path(&next);
            if next_layout != old_layout && next_layout.try_exists().map_err(|e| e.to_string())? {
                return Err("同名布局文件已存在，未覆盖".into());
            }
            let mut layout: LayoutDocument = if old_layout.exists() {
                toml::from_str(&std::fs::read_to_string(&old_layout).map_err(|e| e.to_string())?)
                    .map_err(|e| format!("读取布局失败：{e}"))?
            } else {
                LayoutDocument::default()
            };
            if layout.resources.root.is_empty() {
                layout.resources.root = default_assets_path(old)
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned();
            }
            layout.document.source = name.into();
            let source = toml::to_string_pretty(&layout).map_err(|e| e.to_string())?;
            std::fs::rename(old, &next).map_err(|e| format!("重命名失败：{e}"))?;
            if let Err(error) = atomic_write(&next_layout, source.as_bytes()) {
                return match std::fs::rename(&next, old) {
                    Ok(()) => Err(error),
                    Err(rollback) => Err(format!(
                        "{error}；恢复原文件名失败：{rollback}，文件位于 {}",
                        next.display()
                    )),
                };
            }
            if old_layout != next_layout {
                let _ = std::fs::remove_file(old_layout);
            }
            Ok(DocumentLocation::Loose {
                markdown_path: next,
            })
        }
    }
}

pub fn save_document(
    location: &DocumentLocation,
    document: &ProjectDocument,
    resources: &ResourceBundle,
) -> Result<(), String> {
    match location {
        DocumentLocation::Loose { markdown_path } => {
            save_loose_with_resources(markdown_path, document, resources)
        }
        DocumentLocation::Package { package_path } => save_package(
            package_path,
            document,
            Some(resources),
            None,
            Some(package_path),
        ),
    }
}

pub fn save_loose(markdown_path: &Path, document: &ProjectDocument) -> Result<(), String> {
    let mut layout = document.layout.clone();
    prepare_layout_for_source(&mut layout, markdown_path, &document.markdown);
    let layout_source =
        toml::to_string_pretty(&layout).map_err(|error| format!("序列化布局文件失败: {error}"))?;

    atomic_write(markdown_path, document.markdown.as_bytes())?;
    atomic_write(&sidecar_path(markdown_path), layout_source.as_bytes())?;
    Ok(())
}

pub fn save_loose_with_resources(
    markdown_path: &Path,
    document: &ProjectDocument,
    resources: &ResourceBundle,
) -> Result<(), String> {
    save_loose(markdown_path, document)?;
    let root_name = if document.layout.resources.root.is_empty() {
        default_assets_path(markdown_path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("document.assets")
            .to_string()
    } else {
        document.layout.resources.root.clone()
    };
    validate_package_path(&root_name)?;
    let parent = markdown_path.parent().unwrap_or_else(|| Path::new("."));
    let prefix = format!("{}/", root_name.trim_end_matches('/'));

    for (key, data_url) in resources.entries() {
        let Some(relative) = key.strip_prefix(&prefix) else {
            continue;
        };
        validate_package_path(relative)?;
        let destination = parent.join(&root_name).join(relative);
        if let Some(directory) = destination.parent() {
            std::fs::create_dir_all(directory)
                .map_err(|error| format!("创建资源目录失败: {error}"))?;
        }
        let bytes = decode_data_url(data_url)?;
        atomic_write(&destination, &bytes)?;
    }
    Ok(())
}

pub fn save_package(
    package_path: &Path,
    document: &ProjectDocument,
    resources: Option<&ResourceBundle>,
    loose_source: Option<&Path>,
    package_source: Option<&Path>,
) -> Result<(), String> {
    // Package structure is created only at this explicit serialization boundary.
    let converted;
    let document = if document.package.is_none() {
        converted = document.clone().into_package();
        &converted
    } else {
        document
    };
    let package = document.package_contents()?;
    let document_name = package.document.clone();
    let layout_name = package.layout.clone();
    let resources_name = loose_source
        .map(default_assets_path)
        .as_deref()
        .and_then(Path::file_name)
        .and_then(|value| value.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "{}.assets",
                Path::new(&document_name)
                    .file_stem()
                    .unwrap_or_default()
                    .to_string_lossy()
            )
        });

    validate_package_path(&resources_name)?;

    let mut layout = document.layout.clone();
    layout.document.source = document_name.clone();
    layout.document.source_hash = markdown_hash(&document.markdown);

    let loose_assets = loose_source.map(default_assets_path);
    if loose_assets.as_ref().is_some_and(|path| path.is_dir()) {
        layout.resources.root = resources_name.clone();
    }

    let empty = ResourceBundle::default();
    let entries = package_entries_with_layout(
        package,
        &document.markdown,
        &layout,
        resources.unwrap_or(&empty),
    )?;
    let temporary = temporary_sibling(package_path);
    let result = (|| {
        let file = File::create(&temporary).map_err(|error| format!("创建临时包失败: {error}"))?;
        let mut writer = ZipWriter::new(file);
        let options = SimpleFileOptions::default()
            .compression_method(CompressionMethod::Deflated)
            .unix_permissions(0o644);

        for core in ["manifest.toml", document_name.as_str(), layout_name.as_str()] {
            write_zip_entry(&mut writer, core, &entries[core], options)?;
        }
        for (name, bytes) in &entries {
            if name == "manifest.toml" || name == &document_name || name == &layout_name {
                continue;
            }
            if name.ends_with('/') {
                writer
                    .add_directory(name, options)
                    .map_err(|error| error.to_string())?;
            } else {
                write_zip_entry(&mut writer, name, bytes, options)?;
            }
        }
        if resources.is_none() {
            if let Some(assets_path) = loose_assets.filter(|path| path.is_dir()) {
                add_directory_to_zip(&mut writer, &assets_path, &resources_name, options)?;
            } else if let Some(source) =
                package_source.filter(|path| path.exists() && package.files.is_empty())
            {
                copy_package_resources(&mut writer, source, &layout.resources.root, options)?;
            }
        }

        let file = writer
            .finish()
            .map_err(|error| format!("完成 IPKG 写入失败: {error}"))?;
        file.sync_all()
            .map_err(|error| format!("同步 IPKG 到磁盘失败: {error}"))?;
        replace_file(&temporary, package_path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

fn open_loose(path: &Path) -> Result<LoadedDocument, String> {
    let markdown =
        std::fs::read_to_string(path).map_err(|error| format!("读取文件失败: {error}"))?;
    let layout_path = sidecar_path(path);
    let mut warnings = Vec::new();
    let mut layout = if layout_path.exists() {
        let source = std::fs::read_to_string(&layout_path)
            .map_err(|error| format!("读取布局文件失败: {error}"))?;
        toml::from_str(&source).map_err(|error| format!("解析布局文件失败: {error}"))?
    } else {
        warnings.push("未找到同名布局文件，已使用默认布局".to_string());
        LayoutDocument::default()
    };
    warnings.extend(layout.validate_and_normalize()?);
    warn_if_hash_mismatch(&layout, &markdown, &mut warnings);
    let resources = match load_loose_resources(path, &layout) {
        Ok(resources) => resources,
        Err(error) => {
            warnings.push(error);
            ResourceBundle::default()
        }
    };

    Ok(LoadedDocument {
        document: ProjectDocument {
            markdown,
            layout,
            package: None,
        },
        location: DocumentLocation::Loose {
            markdown_path: path.to_path_buf(),
        },
        resources,
        warnings,
    })
}

fn parse_manifest(manifest_source: &str) -> Result<PackageManifest, String> {
    let manifest: PackageManifest =
        toml::from_str(manifest_source).map_err(|error| format!("解析 IPKG 清单失败: {error}"))?;
    if manifest.format != PACKAGE_FORMAT || manifest.version != PACKAGE_VERSION {
        return Err(format!(
            "不支持的 IPKG 格式或版本：{} v{}",
            manifest.format, manifest.version
        ));
    }
    validate_package_path(&manifest.entry.document)?;
    validate_package_path(&manifest.entry.layout)?;
    if manifest.entry.document.ends_with('/')
        || manifest.entry.layout.ends_with('/')
        || manifest.entry.document == manifest.entry.layout
        || manifest.entry.document == "manifest.toml"
        || manifest.entry.layout == "manifest.toml"
    {
        return Err("包内入口路径重复".into());
    }
    if !manifest.entry.resources.is_empty() {
        validate_package_path(&manifest.entry.resources)?;
    }

    Ok(manifest)
}

// Rebind the editor to the files named by the manifest. Former entry files
// stay in the archive as ordinary files. The caller supplies a working copy.
pub(crate) fn edit_manifest(
    document: &mut ProjectDocument,
    resources: &mut ResourceBundle,
    source: String,
) -> Result<(), String> {
    let entry = parse_manifest(&source)?.entry;
    let package = document.package_contents()?;
    if package.document != entry.document || package.layout != entry.layout {
        let mut entries = package_entries(document, resources)?;
        let body = entries
            .remove(&entry.document)
            .ok_or_else(|| format!("找不到正文入口 {}", entry.document))?;
        let layout_bytes = entries
            .remove(&entry.layout)
            .ok_or_else(|| format!("找不到布局入口 {}", entry.layout))?;
        let layout_source =
            std::str::from_utf8(&layout_bytes).map_err(|_| "布局入口必须是 UTF-8")?;
        let mut layout: LayoutDocument =
            toml::from_str(layout_source).map_err(|e| format!("布局入口无效：{e}"))?;
        layout.validate_and_normalize()?;
        document.markdown = std::str::from_utf8(&body)
            .map_err(|_| "正文入口必须是 UTF-8")?
            .into();
        document.layout = layout;
        entries.remove("manifest.toml");
        let package = document.package_contents_mut()?;
        package.files = entries;
        resources.remove(&entry.document);
        resources.remove(&entry.layout);
        package.document = entry.document;
        package.layout = entry.layout;
        package.layout_source = Some(std::sync::Arc::new(layout_source.into()));
    }
    document.layout.resources.root = entry.resources;
    document.package_contents_mut()?.manifest_source = Some(std::sync::Arc::new(source));
    Ok(())
}

fn open_package(path: &Path) -> Result<LoadedDocument, String> {
    let file = File::open(path).map_err(|error| format!("打开 IPKG 失败: {error}"))?;
    let mut archive = ZipArchive::new(file).map_err(|error| format!("读取 IPKG 失败: {error}"))?;
    validate_archive(&mut archive)?;
    let manifest_source = read_zip_text(&mut archive, "manifest.toml")?;
    let manifest = parse_manifest(&manifest_source)?;
    let markdown = read_zip_text(&mut archive, &manifest.entry.document)?;
    let layout_source = read_zip_text(&mut archive, &manifest.entry.layout)?;
    let mut layout: LayoutDocument =
        toml::from_str(&layout_source).map_err(|error| format!("解析包内布局文件失败: {error}"))?;
    let mut warnings = layout.validate_and_normalize()?;
    warn_if_hash_mismatch(&layout, &markdown, &mut warnings);
    let resources = load_package_resources(&mut archive, &manifest.entry.resources)?;
    let mut package = PackageContents {
        manifest_source: Some(std::sync::Arc::new(manifest_source)),
        layout_source: Some(std::sync::Arc::new(layout_source)),
        document: manifest.entry.document.clone(),
        layout: manifest.entry.layout.clone(),
        ..Default::default()
    };
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|error| error.to_string())?;
        let name = entry.name().to_string();
        if name == "manifest.toml" || name == package.document || name == package.layout {
            continue;
        }
        let mut bytes = Vec::new();
        entry
            .read_to_end(&mut bytes)
            .map_err(|error| error.to_string())?;
        // Only a deliberately exported copy carries private history. Preserve
        // unrelated package members even when their filename happens to match.
        #[cfg(feature = "desktop")]
        if name == history::MEMBER && bytes.starts_with(history::SIGNATURE) {
            continue;
        }
        package.files.insert(name, std::sync::Arc::new(bytes));
    }

    Ok(LoadedDocument {
        document: ProjectDocument {
            markdown,
            layout,
            package: Some(package),
        },
        location: DocumentLocation::Package {
            package_path: path.to_path_buf(),
        },
        resources,
        warnings,
    })
}

fn load_loose_resources(
    markdown_path: &Path,
    layout: &LayoutDocument,
) -> Result<ResourceBundle, String> {
    let root_name = if layout.resources.root.is_empty() {
        default_assets_path(markdown_path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("document.assets")
            .to_string()
    } else {
        layout.resources.root.clone()
    };
    validate_package_path(&root_name)?;
    let directory = markdown_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join(&root_name);
    if !directory.is_dir() {
        return Ok(ResourceBundle::default());
    }

    let mut bundle = ResourceBundle::default();
    let mut count = 0usize;
    let mut total = 0u64;
    load_directory_resources(&directory, &root_name, &mut bundle, &mut count, &mut total)?;
    Ok(bundle)
}

fn load_directory_resources(
    directory: &Path,
    resource_prefix: &str,
    bundle: &mut ResourceBundle,
    count: &mut usize,
    total: &mut u64,
) -> Result<(), String> {
    for entry in
        std::fs::read_dir(directory).map_err(|error| format!("读取资源目录失败: {error}"))?
    {
        let entry = entry.map_err(|error| format!("读取资源条目失败: {error}"))?;
        let file_type = entry
            .file_type()
            .map_err(|error| format!("读取资源类型失败: {error}"))?;
        if file_type.is_symlink() {
            continue;
        }
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let key = format!("{resource_prefix}/{name}");
        validate_package_path(&key)?;
        if file_type.is_dir() {
            load_directory_resources(&path, &key, bundle, count, total)?;
        } else if file_type.is_file() {
            *count += 1;
            if *count > MAX_PACKAGE_FILES {
                return Err("资源文件数量超过限制".to_string());
            }
            let metadata = entry
                .metadata()
                .map_err(|error| format!("读取资源大小失败: {error}"))?;
            *total = total.saturating_add(metadata.len());
            if metadata.len() > MAX_PACKAGE_FILE_BYTES || *total > MAX_PACKAGE_TOTAL_BYTES {
                return Err("资源文件大小超过限制".to_string());
            }
            if let Some(mime) = resource_mime(&path) {
                let bytes = std::fs::read(&path)
                    .map_err(|error| format!("读取资源 {} 失败: {error}", path.display()))?;
                bundle.insert(key, encode_data_url(mime, &bytes));
            }
        }
    }
    Ok(())
}

fn load_package_resources<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    resources_root: &str,
) -> Result<ResourceBundle, String> {
    let mut bundle = ResourceBundle::default();
    if !resources_root.is_empty() {
        validate_package_path(resources_root)?;
    }
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("读取包内资源失败: {error}"))?;
        let name = entry.name().to_string();
        if entry.is_dir() {
            continue;
        }
        let Some(mime) = resource_mime(Path::new(&name)) else {
            continue;
        };
        let mut bytes = Vec::with_capacity(entry.size() as usize);
        entry
            .read_to_end(&mut bytes)
            .map_err(|error| format!("读取包内资源 {name} 失败: {error}"))?;
        bundle.insert(name, encode_data_url(mime, &bytes));
    }
    Ok(bundle)
}

pub(crate) fn encode_data_url(mime: &str, bytes: &[u8]) -> String {
    format!("data:{mime};base64,{}", BASE64.encode(bytes))
}

pub(crate) fn decode_data_url(data_url: &str) -> Result<Vec<u8>, String> {
    let (header, encoded) = data_url
        .split_once(',')
        .ok_or_else(|| "资源 Data URL 格式无效".to_string())?;
    if !header.starts_with("data:") || !header.ends_with(";base64") {
        return Err("仅支持 Base64 资源 Data URL".to_string());
    }
    BASE64
        .decode(encoded)
        .map_err(|error| format!("解码资源失败: {error}"))
}

pub(crate) fn resource_mime(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "avif" => Some("image/avif"),
        "svg" => Some("image/svg+xml"),
        "woff" => Some("font/woff"),
        "woff2" => Some("font/woff2"),
        "ttf" => Some("font/ttf"),
        "otf" => Some("font/otf"),
        _ => None,
    }
}

fn prepare_layout_for_source(layout: &mut LayoutDocument, path: &Path, markdown: &str) {
    layout.document.source = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("document.md")
        .to_string();
    layout.document.source_hash = markdown_hash(markdown);
    if layout.resources.root.is_empty() {
        layout.resources.root = default_assets_path(path)
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("document.assets")
            .to_string();
    }
}

fn markdown_hash(markdown: &str) -> String {
    format!("sha256:{:x}", Sha256::digest(markdown.as_bytes()))
}

fn warn_if_hash_mismatch(layout: &LayoutDocument, markdown: &str, warnings: &mut Vec<String>) {
    if !layout.document.source_hash.is_empty()
        && layout.document.source_hash != markdown_hash(markdown)
    {
        warnings.push(STALE_LAYOUT_WARNING.to_string());
    }
}

pub(crate) fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let temporary = temporary_sibling(path);
    let result = (|| {
        let mut file =
            File::create(&temporary).map_err(|error| format!("创建临时文件失败: {error}"))?;
        file.write_all(bytes)
            .and_then(|_| file.sync_all())
            .map_err(|error| format!("写入临时文件失败: {error}"))?;
        replace_file(&temporary, path)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }
    result
}

pub(crate) fn temporary_sibling(path: &Path) -> PathBuf {
    let name = path
        .file_name()
        .and_then(|value| value.to_str())
        .unwrap_or("document");
    let seq = TEMP_SEQUENCE.fetch_add(1, Ordering::Relaxed);
    path.with_file_name(format!(".{name}.{}.{seq}.tmp", std::process::id()))
}

#[cfg(not(windows))]
pub(crate) fn replace_file(temporary: &Path, destination: &Path) -> Result<(), String> {
    std::fs::rename(temporary, destination).map_err(|error| format!("提交文件失败: {error}"))
}

#[cfg(windows)]
pub(crate) fn replace_file(temporary: &Path, destination: &Path) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::ReplaceFileW;

    if !destination.exists() {
        return std::fs::rename(temporary, destination)
            .map_err(|error| format!("提交文件失败: {error}"));
    }
    let destination: Vec<u16> = destination
        .as_os_str()
        .encode_wide()
        .chain(Some(0))
        .collect();
    let temporary: Vec<u16> = temporary.as_os_str().encode_wide().chain(Some(0)).collect();
    if unsafe {
        ReplaceFileW(
            destination.as_ptr(),
            temporary.as_ptr(),
            std::ptr::null(),
            0,
            std::ptr::null(),
            std::ptr::null(),
        )
    } == 0
    {
        Err(format!("提交文件失败: {}", std::io::Error::last_os_error()))
    } else {
        Ok(())
    }
}

fn write_zip_entry<W: Write + Seek>(
    writer: &mut ZipWriter<W>,
    name: &str,
    bytes: &[u8],
    options: SimpleFileOptions,
) -> Result<(), String> {
    writer
        .start_file(name, options)
        .and_then(|_| writer.write_all(bytes).map_err(Into::into))
        .map_err(|error: zip::result::ZipError| format!("写入 IPKG 条目 {name} 失败: {error}"))
}

fn add_directory_to_zip<W: Write + Seek>(
    writer: &mut ZipWriter<W>,
    directory: &Path,
    archive_root: &str,
    options: SimpleFileOptions,
) -> Result<(), String> {
    for entry in
        std::fs::read_dir(directory).map_err(|error| format!("读取资源目录失败: {error}"))?
    {
        let entry = entry.map_err(|error| format!("读取资源条目失败: {error}"))?;
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().to_string();
        let archive_name = format!("{archive_root}/{name}");
        validate_package_path(&archive_name)?;
        if path.is_dir() {
            add_directory_to_zip(writer, &path, &archive_name, options)?;
        } else if path.is_file() {
            let bytes = std::fs::read(&path)
                .map_err(|error| format!("读取资源 {} 失败: {error}", path.display()))?;
            write_zip_entry(writer, &archive_name, &bytes, options)?;
        }
    }
    Ok(())
}

fn copy_package_resources<W: Write + Seek>(
    writer: &mut ZipWriter<W>,
    source_package: &Path,
    resources_root: &str,
    options: SimpleFileOptions,
) -> Result<(), String> {
    if resources_root.is_empty() {
        return Ok(());
    }
    validate_package_path(resources_root)?;
    let file =
        File::open(source_package).map_err(|error| format!("读取原 IPKG 资源失败: {error}"))?;
    let mut archive =
        ZipArchive::new(file).map_err(|error| format!("读取原 IPKG 失败: {error}"))?;
    validate_archive(&mut archive)?;
    let prefix = format!("{}/", resources_root.trim_end_matches('/'));
    for index in 0..archive.len() {
        let mut entry = archive
            .by_index(index)
            .map_err(|error| format!("读取原 IPKG 资源失败: {error}"))?;
        let name = entry.name().to_string();
        if entry.is_dir() || !name.starts_with(&prefix) {
            continue;
        }
        let mut bytes = Vec::with_capacity(entry.size() as usize);
        entry
            .read_to_end(&mut bytes)
            .map_err(|error| format!("读取包内资源 {name} 失败: {error}"))?;
        write_zip_entry(writer, &name, &bytes, options)?;
    }
    Ok(())
}

fn read_zip_text<R: Read + Seek>(
    archive: &mut ZipArchive<R>,
    name: &str,
) -> Result<String, String> {
    let mut file = archive
        .by_name(name)
        .map_err(|error| format!("IPKG 缺少 {name}: {error}"))?;
    if file.size() > MAX_PACKAGE_FILE_BYTES {
        return Err(format!("IPKG 条目 {name} 超过大小限制"));
    }
    let mut source = String::new();
    file.read_to_string(&mut source)
        .map_err(|error| format!("读取 IPKG 条目 {name} 失败: {error}"))?;
    Ok(source)
}

fn validate_archive<R: Read + Seek>(archive: &mut ZipArchive<R>) -> Result<(), String> {
    if archive.len() > MAX_PACKAGE_FILES {
        return Err("IPKG 包含的文件数量超过限制".to_string());
    }
    let mut total = 0u64;
    let mut names = std::collections::BTreeSet::new();
    for index in 0..archive.len() {
        let file = archive
            .by_index(index)
            .map_err(|error| format!("检查 IPKG 条目失败: {error}"))?;
        if file.enclosed_name().is_none() || file.is_symlink() {
            return Err(format!("IPKG 包含不安全路径：{}", file.name()));
        }
        validate_package_path(file.name())?;
        if !names.insert(file.name().to_string()) {
            return Err("文档包包含重复路径".into());
        }
        if file.size() > MAX_PACKAGE_FILE_BYTES {
            return Err(format!("IPKG 条目过大：{}", file.name()));
        }
        total = total.saturating_add(file.size());
        if total > MAX_PACKAGE_TOTAL_BYTES {
            return Err("IPKG 解压后总大小超过限制".to_string());
        }
    }
    Ok(())
}

fn manifest_text(package: &PackageContents, layout: &LayoutDocument) -> Result<String, String> {
    if let Some(raw) = &package.manifest_source {
        let mut parsed: toml_edit::Document = raw.parse().map_err(|e| format!("清单无效：{e}"))?;
        if parsed["entry"]
            .get("resources")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            != layout.resources.root
        {
            parsed["entry"]["resources"] = toml_edit::value(&layout.resources.root);
            return Ok(parsed.to_string());
        }
        return Ok(raw.as_ref().clone());
    }
    let manifest = PackageManifest {
        format: PACKAGE_FORMAT.into(),
        version: PACKAGE_VERSION,
        entry: PackageEntry {
            document: package.document.clone(),
            layout: package.layout.clone(),
            resources: layout.resources.root.clone(),
        },
    };
    toml::to_string_pretty(&manifest).map_err(|e| e.to_string())
}

// Keep comments and additional TOML keys when the paged editor changes a
// modeled setting (including the generated body hash).
fn patch_layout_table(
    text: &mut dyn toml_edit::TableLike,
    before: &dyn toml_edit::TableLike,
    after: &dyn toml_edit::TableLike,
) {
    for (key, _) in before.iter() {
        if !after.contains_key(key) {
            text.remove(key);
        }
    }
    for (key, next) in after.iter() {
        let old = before.get(key);
        if old.is_some_and(|old| old.to_string() == next.to_string()) {
            continue;
        }
        if let (Some(target), Some(old), Some(next)) = (
            text.get_mut(key).and_then(|v| v.as_table_like_mut()),
            old.and_then(|v| v.as_table_like()),
            next.as_table_like(),
        ) {
            patch_layout_table(target, old, next);
        } else {
            text.insert(key, next.clone());
        }
    }
}

pub(crate) fn layout_text(
    package: &PackageContents,
    layout: &LayoutDocument,
) -> Result<String, String> {
    let Some(raw) = &package.layout_source else {
        return toml::to_string_pretty(layout).map_err(|e| e.to_string());
    };
    let mut parsed: LayoutDocument = toml::from_str(raw).map_err(|e| format!("布局无效：{e}"))?;
    parsed.validate_and_normalize()?;
    if &parsed == layout {
        return Ok(raw.as_ref().clone());
    }
    let mut text: toml_edit::Document = raw.parse().map_err(|e| format!("布局无效：{e}"))?;
    let before = toml_edit::ser::to_document(&parsed).map_err(|e| e.to_string())?;
    let after = toml_edit::ser::to_document(layout).map_err(|e| e.to_string())?;
    patch_layout_table(text.as_table_mut(), before.as_table(), after.as_table());
    Ok(text.to_string())
}

fn package_entries_with_layout(
    package: &PackageContents,
    markdown: &str,
    layout: &LayoutDocument,
    resources: &ResourceBundle,
) -> Result<std::collections::BTreeMap<String, std::sync::Arc<Vec<u8>>>, String> {
    if !layout.resources.root.is_empty() {
        validate_package_path(&layout.resources.root)?;
    }
    let mut entries = package.files.clone();
    let source = &package.document;
    let layout_name = &package.layout;
    for name in [source.as_str(), layout_name.as_str()] {
        validate_package_path(name)?;
    }
    if source.ends_with('/')
        || layout_name.ends_with('/')
        || source == layout_name
        || source == "manifest.toml"
        || layout_name == "manifest.toml"
    {
        return Err("文档包的入口路径不能重复".into());
    }
    for (name, data) in resources.entries() {
        entries.insert(name.clone(), std::sync::Arc::new(decode_data_url(data)?));
    }
    entries.insert(
        "manifest.toml".into(),
        std::sync::Arc::new(manifest_text(package, layout)?.into_bytes()),
    );
    entries.insert(
        source.clone(),
        std::sync::Arc::new(markdown.as_bytes().to_vec()),
    );
    entries.insert(
        layout_name.clone(),
        std::sync::Arc::new(layout_text(package, layout)?.into_bytes()),
    );
    let mut total = 0u64;
    if entries.len() > MAX_PACKAGE_FILES {
        return Err("文档包文件数量超过限制".into());
    }
    for (name, bytes) in &entries {
        validate_package_path(name)?;
        total += bytes.len() as u64;
        if bytes.len() as u64 > MAX_PACKAGE_FILE_BYTES || total > MAX_PACKAGE_TOTAL_BYTES {
            return Err("文档包文件大小超过限制".into());
        }
    }
    Ok(entries)
}

/// The same generated core files are used by the browser and package tools.
pub(crate) fn package_entries(
    document: &ProjectDocument,
    resources: &ResourceBundle,
) -> Result<std::collections::BTreeMap<String, std::sync::Arc<Vec<u8>>>, String> {
    let package = document.package_contents()?;
    let mut layout = document.layout.clone();
    layout.document.source = package.document.clone();
    layout.document.source_hash = markdown_hash(&document.markdown);
    package_entries_with_layout(package, &document.markdown, &layout, resources)
}

pub(crate) fn validate_package_path(path: &str) -> Result<(), String> {
    if path.is_empty()
        || path.contains(['\\', '\0', ':'])
        || path.split('/').any(|part| part == "." || part == "..")
    {
        return Err(format!("无效的包内路径：{path}"));
    }
    if path
        .trim_end_matches('/')
        .split('/')
        .any(|part| part.is_empty())
    {
        return Err(format!("无效的包内路径：{path}"));
    }
    let candidate = Path::new(path);
    if candidate.is_absolute()
        || candidate
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(format!("不安全的包内路径：{path}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_directory() -> PathBuf {
        let suffix = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("系统时间应有效")
            .as_nanos();
        let path = std::env::temp_dir().join(format!("infinite-editor-{suffix}"));
        std::fs::create_dir_all(&path).expect("应创建测试目录");
        path
    }

    #[test]
    fn editable_package_sources_survive_save_and_reopen() {
        use crate::document::package::{file_version, PackageWorkspace};
        let directory = test_directory();
        let path = directory.join("sources.ipkg");
        let mut doc = ProjectDocument::new_package("original".into());
        let mut resources = ResourceBundle::default();
        let mut files = PackageWorkspace {
            document: &mut doc,
            resources: &mut resources,
        };
        files
            .write("alternate.md", b"second".to_vec(), None)
            .unwrap();
        let original = files.read("manifest.toml").unwrap();
        let manifest = String::from_utf8(original.as_ref().clone()).unwrap();
        for invalid in [
            "[",
            "../outside",
            "absent.md",
            "manifest.toml",
            "document.layout.toml",
        ] {
            let before = files.document.clone();
            let bad = manifest.replace("document.md", invalid);
            assert!(files
                .write(
                    "manifest.toml",
                    bad.into_bytes(),
                    Some(&file_version(&original))
                )
                .is_err());
            assert_eq!(*files.document, before);
        }
        let manifest = format!(
            "# package comment\n{}",
            manifest.replace("document.md", "alternate.md")
        );
        files
            .write(
                "manifest.toml",
                manifest.as_bytes().to_vec(),
                Some(&file_version(&original)),
            )
            .unwrap();
        assert_eq!(files.document.markdown, "second");
        assert_eq!(files.read("document.md").unwrap().as_slice(), b"original");
        let layout = files.read("document.layout.toml").unwrap();
        let text = format!(
            "# layout comment\n{}",
            std::str::from_utf8(&layout).unwrap()
        );
        files
            .write(
                "document.layout.toml",
                text.into_bytes(),
                Some(&file_version(&layout)),
            )
            .unwrap();
        files
            .write(
                "alternate.md",
                b"edited".to_vec(),
                Some(&file_version(b"second")),
            )
            .unwrap();
        doc.layout.margins.left_mm = 15.0;
        save_package(&path, &doc, Some(&resources), None, None).unwrap();
        let mut opened = open_document(&path).unwrap();
        assert_eq!(opened.document.markdown, "edited");
        assert_eq!(opened.document.layout.margins.left_mm, 15.0);
        assert!(opened.warnings.is_empty());
        let files = PackageWorkspace {
            document: &mut opened.document,
            resources: &mut opened.resources,
        };
        assert_eq!(
            files.read("manifest.toml").unwrap().as_slice(),
            manifest.as_bytes()
        );
        assert!(files
            .read("document.layout.toml")
            .unwrap()
            .starts_with(b"# layout comment\n"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn markdown_gets_package_contents_only_when_explicitly_saved_as_a_package() {
        let directory = test_directory();
        let path = directory.join("notes.md");
        std::fs::write(&path, "# Markdown only").unwrap();
        let loaded = open_document(&path).unwrap();
        assert!(loaded.document.package.is_none());
        assert!(package_entries(&loaded.document, &loaded.resources).is_err());
        save_document(&loaded.location, &loaded.document, &loaded.resources).unwrap();
        assert!(open_document(&path).unwrap().document.package.is_none());
        let package_path = path.with_extension("ipkg");
        assert!(!package_path.exists());
        save_package(
            &package_path,
            &loaded.document,
            Some(&loaded.resources),
            Some(&path),
            None,
        )
        .unwrap();
        let package = open_document(&package_path).unwrap();
        assert!(package.document.package.is_some());
        assert_eq!(package.document.markdown, loaded.document.markdown);
        assert!(loaded.document.package.is_none());
        let markdown_path = directory.join("unpacked.md");
        save_loose_with_resources(&markdown_path, &package.document, &package.resources).unwrap();
        assert!(open_document(&markdown_path)
            .unwrap()
            .document
            .package
            .is_none());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn rename_changes_the_real_path_and_preserves_loose_resources_and_layout() {
        let directory = test_directory();
        let old = directory.join("original.md");
        let next = directory.join("新名称.md");
        let mut document = ProjectDocument::new("![image](original.assets/cover.png)".into());
        document.layout.document.title = "旧元数据标题".into();
        let mut resources = ResourceBundle::default();
        resources.insert(
            "original.assets/cover.png".into(),
            encode_data_url("image/png", &[1, 2, 3]),
        );
        save_loose_with_resources(&old, &document, &resources).unwrap();
        let location = rename_document(
            &DocumentLocation::Loose {
                markdown_path: old.clone(),
            },
            "新名称.md",
        )
        .unwrap();
        assert_eq!(location.path(), next);
        assert!(!old.exists());
        assert!(!sidecar_path(&old).exists());
        let loaded = open_document(&next).unwrap();
        assert_eq!(loaded.document.markdown, document.markdown);
        assert_eq!(loaded.document.layout.resources.root, "original.assets");
        assert_eq!(loaded.resources, resources);
        assert_eq!(loaded.document.layout.document.source, "新名称.md");
        save_document(&location, &loaded.document, &loaded.resources).unwrap();
        assert_eq!(open_document(&next).unwrap().resources, resources);
        std::fs::write(&old, "existing").unwrap();
        assert!(rename_document(&location, "original.md").is_err());
        assert_eq!(std::fs::read_to_string(&old).unwrap(), "existing");
        assert!(rename_document(&location, "../escape.md").is_err());
        let package = directory.join("original.ipkg");
        save_package(&package, &document, Some(&resources), None, None).unwrap();
        let renamed = rename_document(
            &DocumentLocation::Package {
                package_path: package.clone(),
            },
            "新名称.ipkg",
        )
        .unwrap();
        assert!(!package.exists());
        assert_eq!(
            open_document(renamed.path()).unwrap().document.markdown,
            document.markdown
        );
        assert!(rename_document(&location, "missing/escape.md").is_err());
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn loose_document_saves_and_restores_layout() {
        let directory = test_directory();
        let path = directory.join("proposal.md");
        let assets = directory.join("proposal.assets");
        std::fs::create_dir_all(&assets).expect("应创建资源目录");
        std::fs::write(assets.join("cover.png"), b"fake-png").expect("应创建图片资源");
        let mut document = ProjectDocument::new("# 标题".to_string());
        document.layout.paper.mode = crate::document::PaperMode::Custom;
        document.layout.paper.width_mm = 180.0;
        document.layout.margins.left_mm = 16.0;
        document.layout.page_furniture.header.enabled = true;
        document.layout.page_furniture.header.style.color = "#123456".into();
        document.layout.page_furniture.footer.style.font_size_pt = 12.0;
        document.layout.page_furniture.header.style.margin_left_mm = Some(4.0);
        document.layout.page_furniture.header.style.padding_left_mm = 1.0;
        document.layout.page_furniture.header.left = serde_json::from_value(serde_json::json!([
            { "kind": "image", "src": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQiO0DAAGsAQzvOxmOAAAAAElFTkSuQmCC", "alt": "标识", "width_mm": 4.0, "height_mm": 4.0 }
        ])).unwrap();
        document.layout.page_furniture.footer.style.margin_bottom_mm = 2.0;

        save_loose(&path, &document).expect("应保存松散文档");
        let loaded = open_document(&path).expect("应打开松散文档");

        assert_eq!(loaded.document.markdown, "# 标题");
        assert_eq!(loaded.document.layout.paper.width_mm, 180.0);
        assert_eq!(loaded.document.layout.margins.left_mm, 16.0);
        assert!(loaded
            .resources
            .entries()
            .contains_key("proposal.assets/cover.png"));
        assert_eq!(
            loaded.document.layout.page_furniture,
            document.layout.page_furniture
        );
        assert!(sidecar_path(&path).exists());
        std::fs::remove_dir_all(directory).expect("应清理测试目录");
    }

    #[test]
    fn save_writes_in_memory_resources_to_loose_document() {
        let directory = test_directory();
        let path = directory.join("notes.md");
        let location = DocumentLocation::Loose {
            markdown_path: path.clone(),
        };
        let mut document =
            ProjectDocument::new("![粘贴的图片](document.assets/pasted-image.png)".to_string());
        document.layout.resources.root = "document.assets".to_string();
        let mut resources = ResourceBundle::default();
        resources.insert(
            "document.assets/pasted-image.png".to_string(),
            "data:image/png;base64,AQID".to_string(),
        );

        save_document(&location, &document, &resources).expect("保存时应写出内存图片资源");

        assert_eq!(
            std::fs::read(directory.join("document.assets/pasted-image.png"))
                .expect("粘贴图片应存在于资源目录"),
            vec![1, 2, 3],
        );
        std::fs::remove_dir_all(directory).expect("应清理测试目录");
    }

    #[test]
    fn package_save_includes_in_memory_resources() {
        let directory = test_directory();
        let package_path = directory.join("notes.ipkg");
        let mut document =
            ProjectDocument::new("![粘贴的图片](document.assets/pasted-image.png)".to_string());
        document.layout.resources.root = "document.assets".to_string();
        let mut resources = ResourceBundle::default();
        resources.insert(
            "document.assets/pasted-image.png".to_string(),
            "data:image/png;base64,AQID".to_string(),
        );

        save_package(&package_path, &document, Some(&resources), None, None)
            .expect("IPKG 应保存内存图片资源");

        let loaded = open_document(&package_path).expect("应重新打开 IPKG");
        assert_eq!(
            loaded.resources.get("document.assets/pasted-image.png"),
            Some("data:image/png;base64,AQID"),
        );
        std::fs::remove_dir_all(directory).expect("应清理测试目录");
    }

    #[test]
    fn package_round_trip_preserves_rich_table_source() {
        let directory = test_directory();
        let path = directory.join("table.ipkg");
        let markdown = "<table><tbody>\n<tr><td rowspan=\"2\"><p>第一段</p><p>第二段</p><ul><li>条目</li></ul></td><td>本行</td></tr>\n<tr><td>下一行</td></tr>\n</tbody></table>";
        let document = ProjectDocument::new(markdown.to_string());
        save_package(&path, &document, None, None, None).unwrap();
        let opened = open_document(&path).unwrap();
        assert_eq!(opened.document.markdown, markdown);
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn legacy_infdoc_round_trip_preserves_document_and_layout() {
        let directory = test_directory();
        let loose_path = directory.join("proposal.md");
        let package_path = directory.join("proposal.infdoc");
        let assets_path = directory.join("proposal.assets");
        std::fs::create_dir_all(&assets_path).expect("应创建资源目录");
        std::fs::write(assets_path.join("cover.png"), b"fake-png").expect("应创建测试资源");
        let mut document = ProjectDocument::new("# 可移植文档".to_string());
        document.layout.paper.mode = crate::document::PaperMode::A5;
        document.layout.page_furniture.footer.enabled = true;
        document.layout.page_furniture.footer.style.separator = true;
        document.layout.page_furniture.footer.right = serde_json::from_value(serde_json::json!([
            { "kind": "image", "src": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQiO0DAAGsAQzvOxmOAAAAAElFTkSuQmCC", "alt": "标识", "width_mm": 4.0, "height_mm": 4.0 }
        ])).unwrap();

        save_package(&package_path, &document, None, Some(&loose_path), None).expect("应创建 IPKG");
        let mut loaded = open_document(&package_path).expect("应打开 IPKG");

        assert_eq!(loaded.document.markdown, document.markdown);
        assert_eq!(loaded.document.layout.paper, document.layout.paper);
        assert_eq!(
            loaded.document.layout.page_furniture,
            document.layout.page_furniture
        );
        assert!(loaded
            .resources
            .entries()
            .contains_key("proposal.assets/cover.png"));
        assert!(matches!(loaded.location, DocumentLocation::Package { .. }));

        loaded.document.markdown.push_str("\n\n正文");
        save_document(&loaded.location, &loaded.document, &loaded.resources)
            .expect("重新保存不应丢失包内资源");
        let file = File::open(&package_path).expect("应打开生成的包");
        let mut archive = ZipArchive::new(file).expect("应读取生成的包");
        let mut resource = Vec::new();
        archive
            .by_name("proposal.assets/cover.png")
            .expect("包内资源应被保留")
            .read_to_end(&mut resource)
            .expect("应读取包内资源");
        assert_eq!(resource, b"fake-png");

        let unpacked_directory = directory.join("unpacked");
        std::fs::create_dir(&unpacked_directory).expect("应创建解包目录");
        let unpacked_markdown = unpacked_directory.join("renamed.md");
        save_loose_with_resources(&unpacked_markdown, &loaded.document, &loaded.resources)
            .expect("另存为 Markdown 项目时应释放资源");
        assert_eq!(
            std::fs::read(unpacked_directory.join("proposal.assets/cover.png"))
                .expect("应写出项目资源"),
            b"fake-png"
        );
        std::fs::remove_dir_all(directory).expect("应清理测试目录");
    }

    #[test]
    fn package_paths_cannot_escape_archive_root() {
        assert!(validate_package_path("assets/image.png").is_ok());
        assert!(validate_package_path("../secret.txt").is_err());
        assert!(validate_package_path("/etc/passwd").is_err());
        assert!(validate_package_path("assets\\image.png").is_err());
    }
    #[test]
    fn ipkg_workspace_retains_all_entries_and_deletions_across_saves() {
        use crate::document::package::{file_version, PackageWorkspace};
        let directory = test_directory();
        let path = directory.join("workspace.ipkg");
        let mut document = ProjectDocument::new_package("# Workspace".into());
        document.package_contents_mut().unwrap().document = "pages/main.md".into();
        document.package_contents_mut().unwrap().layout = "settings/layout.toml".into();
        document
            .package_contents_mut()
            .unwrap()
            .files
            .insert("empty/".into(), std::sync::Arc::new(vec![]));
        let mut resources = ResourceBundle::default();
        {
            let mut workspace = PackageWorkspace {
                document: &mut document,
                resources: &mut resources,
            };
            workspace
                .write("notes/plan.txt", b"keep me".to_vec(), None)
                .unwrap();
            workspace
                .write("attachments/raw.bin", vec![0, 255, 4], None)
                .unwrap();
            workspace
                .write("pictures/cover.png", vec![0, 7, 3], None)
                .unwrap();
        }
        save_package(&path, &document, Some(&resources), None, None).unwrap();
        let mut loaded = open_document(&path).unwrap();
        assert_eq!(
            loaded.document.package_contents().unwrap().document,
            "pages/main.md"
        );
        assert_eq!(
            loaded.document.package_contents().unwrap().layout,
            "settings/layout.toml"
        );
        assert!(loaded
            .document
            .package_contents()
            .unwrap()
            .files
            .contains_key("empty/"));
        assert!(loaded.resources.get("pictures/cover.png").is_some());
        {
            let before = loaded.document.clone();
            let mut workspace = PackageWorkspace {
                document: &mut loaded.document,
                resources: &mut loaded.resources,
            };
            let version = file_version(&workspace.read("notes/plan.txt").unwrap());
            workspace
                .write("notes/plan.txt", b"updated".to_vec(), Some(&version))
                .unwrap();
            assert_ne!(*workspace.document, before);
            let version = file_version(&workspace.read("pictures/cover.png").unwrap());
            workspace.remove("pictures/cover.png", &version).unwrap();
        }
        save_document(&loaded.location, &loaded.document, &loaded.resources).unwrap();
        let reopened = open_document(&path).unwrap();
        assert_eq!(
            &**reopened
                .document
                .package_contents()
                .unwrap()
                .files
                .get("notes/plan.txt")
                .unwrap(),
            b"updated"
        );
        assert_eq!(
            &**reopened
                .document
                .package_contents()
                .unwrap()
                .files
                .get("attachments/raw.bin")
                .unwrap(),
            &[0, 255, 4]
        );
        assert!(reopened.resources.get("pictures/cover.png").is_none());
        assert!(!reopened
            .document
            .package_contents()
            .unwrap()
            .files
            .contains_key("pictures/cover.png"));
        for extension in ["infdoc", "idoc", "IPKG"] {
            let legacy = path.with_extension(extension);
            std::fs::copy(&path, &legacy).unwrap();
            assert_eq!(
                open_document(&legacy).unwrap().document.markdown,
                "# Workspace"
            );
        }
        let idris = directory.join("idris.ipkg");
        std::fs::write(&idris, "package sample\nmodules = Main\n").unwrap();
        assert!(open_document(&idris).is_err());
        assert!(std::fs::read_to_string(&idris)
            .unwrap()
            .starts_with("package sample"));
        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn save_rename_collision_and_large_resource_package_integrity() {
        let directory = test_directory();
        let pkg_path = directory.join("large.ipkg");

        let mut markdown = String::with_capacity(110 * 1024);
        markdown.push_str("# 大型文档压力测试\n\n");
        let section = concat!(
            "## 章节\n\n",
            "正文段落包含公式 $E = mc^2$ 与脚注引用 [^n1]。\n\n",
            "+-------+-------+\n| 左列  | 右列  |\n+-------+-------+\n\n"
        );
        while markdown.len() < 100 * 1024 {
            markdown.push_str(section);
        }
        markdown.push_str("[^n1]: 共享脚注内容。\n");

        let mut document = ProjectDocument::new_package(markdown.clone());
        document.layout.paper.mode = crate::document::PaperMode::A5;
        document.layout.margins.left_mm = 22.0;

        let mut resources = ResourceBundle::default();
        let mut expected_bytes = Vec::new();
        for index in 0..20usize {
            let key = format!("document.assets/img-{index:02}.png");
            let bytes: Vec<u8> = (0..(100 * 1024))
                .map(|offset| ((offset + index * 37) % 251) as u8)
                .collect();
            let encoded = encode_data_url("image/png", &bytes);
            resources.insert(key.clone(), encoded);
            expected_bytes.push((key, bytes));
        }

        // Save and reopen large .ipkg with 20 × 100 KiB binary resources.
        save_package(&pkg_path, &document, Some(&resources), None, None).unwrap();
        let loaded = open_document(&pkg_path).unwrap();
        assert_eq!(loaded.document.markdown, markdown);
        assert_eq!(loaded.document.layout.paper, document.layout.paper);
        assert_eq!(
            loaded.document.layout.margins.left_mm,
            document.layout.margins.left_mm
        );
        for (key, bytes) in &expected_bytes {
            let actual = decode_data_url(loaded.resources.get(key).expect("missing resource"))
                .expect("valid data url");
            assert_eq!(&actual, bytes, "resource mismatch for {key}");
        }

        // Rename .ipkg and verify old path is gone and resources remain byte-identical.
        let renamed_pkg = rename_document(&loaded.location, "large-renamed.ipkg").unwrap();
        assert!(!pkg_path.exists());
        let reopened = open_document(renamed_pkg.path()).unwrap();
        assert_eq!(reopened.document.markdown, markdown);
        for (key, bytes) in &expected_bytes {
            let actual = decode_data_url(reopened.resources.get(key).expect("missing resource"))
                .expect("valid data url");
            assert_eq!(&actual, bytes, "resource mismatch after rename for {key}");
        }

        // Rename onto an existing file must fail without overwriting either file.
        let conflict_path = directory.join("conflict.ipkg");
        std::fs::write(&conflict_path, b"do-not-overwrite").unwrap();
        assert!(rename_document(&renamed_pkg, "conflict.ipkg").is_err());
        assert_eq!(
            std::fs::read(&conflict_path).unwrap(),
            b"do-not-overwrite"
        );
        assert!(renamed_pkg.path().exists());

        // Loose Markdown save, reopen, rename, reopen integrity check.
        let loose_path = directory.join("document.md");
        save_loose_with_resources(&loose_path, &reopened.document, &reopened.resources).unwrap();
        let loose_loaded = open_document(&loose_path).unwrap();
        assert_eq!(loose_loaded.document.markdown, markdown);
        assert_eq!(loose_loaded.document.layout.paper, document.layout.paper);
        let loose_renamed = rename_document(&loose_loaded.location, "document-renamed.md").unwrap();
        assert!(!loose_path.exists());
        let loose_reopened = open_document(loose_renamed.path()).unwrap();
        assert_eq!(loose_reopened.document.markdown, markdown);
        assert_eq!(loose_reopened.document.layout.paper, document.layout.paper);
        assert_eq!(
            loose_reopened.document.layout.resources.root,
            "document.assets"
        );
        for (key, bytes) in &expected_bytes {
            let actual =
                decode_data_url(loose_reopened.resources.get(key).expect("missing loose resource"))
                    .expect("valid data url");
            assert_eq!(&actual, bytes, "loose resource mismatch for {key}");
        }

        std::fs::remove_dir_all(directory).unwrap();
    }

    #[test]
    fn temporary_sibling_is_unique_and_atomic_write_cleans_up_on_failure() {
        let directory = test_directory();
        let target = directory.join("occupied-dir");
        std::fs::create_dir(&target).unwrap();

        let first = temporary_sibling(&target);
        let second = temporary_sibling(&target);
        assert_ne!(first, second);

        assert!(atomic_write(&target, b"should fail").is_err());
        let lingering: Vec<_> = std::fs::read_dir(&directory)
            .unwrap()
            .flatten()
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "tmp"))
            .collect();
        assert!(lingering.is_empty(), "leftover tmp files: {lingering:?}");

        std::fs::remove_dir_all(directory).unwrap();
    }
}
