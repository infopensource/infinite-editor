//! Bundled fonts and desktop font discovery. Custom fonts stay in the app directory.
use dioxus::prelude::*;
use serde::Serialize;

pub const FONT_DIRECTORY: Asset = asset!("/assets/fonts");
pub const BUNDLED_FONTS: &[(&str, &str)] = &[
    (
        "Noto Sans CJK SC",
        "noto-sans-cjk-sc/NotoSansCJKsc-Regular.otf",
    ),
    (
        "Noto Serif CJK SC",
        "noto-serif-cjk-sc/NotoSerifCJKsc-Regular.otf",
    ),
    ("Carlito", "carlito/Carlito-Regular.ttf"),
];

#[derive(Clone, Default, Serialize)]
pub struct FontCatalog {
    pub entries: Vec<FontEntry>,
    pub directory: Option<String>,
    pub error: Option<String>,
    #[serde(skip)]
    pub css: String,
}

#[derive(Clone, Serialize)]
pub struct FontEntry {
    pub family: String,
    pub source: &'static str,
}

pub fn bundled_catalog() -> FontCatalog {
    FontCatalog {
        entries: BUNDLED_FONTS
            .iter()
            .map(|(family, _)| FontEntry {
                family: (*family).into(),
                source: "应用字体",
            })
            .collect(),
        ..Default::default()
    }
}

pub fn bundled_css() -> String {
    BUNDLED_FONTS.iter().map(|(family, file)| format!(
        "@font-face{{font-family:\"{family}\";src:url(\"{FONT_DIRECTORY}/{file}\");font-weight:400;font-style:normal;font-display:swap;}}"
    )).collect()
}

#[cfg(feature = "desktop")]
mod desktop {
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use std::{
        collections::BTreeMap,
        path::{Path, PathBuf},
        sync::OnceLock,
    };

    static CATALOG: OnceLock<FontCatalog> = OnceLock::new();

    pub fn directory() -> Result<PathBuf, String> {
        std::env::var_os("INFINITE_EDITOR_FONT_DIR")
            .map(PathBuf::from)
            .map(Ok)
            .unwrap_or_else(|| crate::settings::path().map(|path| path.with_file_name("fonts")))
    }

    fn system_directories() -> Vec<PathBuf> {
        let mut directories = Vec::new();
        if cfg!(target_os = "windows") {
            if let Some(root) = std::env::var_os("WINDIR") {
                directories.push(PathBuf::from(root).join("Fonts"));
            }
            if let Some(root) = std::env::var_os("LOCALAPPDATA") {
                directories.push(PathBuf::from(root).join("Microsoft/Windows/Fonts"));
            }
        } else if cfg!(target_os = "macos") {
            directories.extend([
                PathBuf::from("/System/Library/Fonts"),
                PathBuf::from("/Library/Fonts"),
            ]);
            if let Some(home) = std::env::var_os("HOME") {
                directories.push(PathBuf::from(home).join("Library/Fonts"));
            }
        } else {
            directories.extend([
                PathBuf::from("/usr/share/fonts"),
                PathBuf::from("/usr/local/share/fonts"),
            ]);
            let data = std::env::var_os("XDG_DATA_HOME")
                .map(PathBuf::from)
                .or_else(|| {
                    std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local/share"))
                });
            if let Some(data) = data {
                directories.push(data.join("fonts"));
            }
            if let Some(home) = std::env::var_os("HOME") {
                directories.push(PathBuf::from(home).join(".fonts"));
            }
            if let Some(roots) = std::env::var_os("XDG_DATA_DIRS") {
                directories.extend(std::env::split_paths(&roots).map(|path| path.join("fonts")));
            }
        }
        directories
    }

    fn font_files(directory: &Path, output: &mut Vec<PathBuf>, depth: usize) {
        if depth > 16 {
            return;
        }
        let Ok(entries) = std::fs::read_dir(directory) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let Ok(kind) = entry.file_type() else {
                continue;
            };
            if kind.is_dir() {
                font_files(&path, output, depth + 1);
            } else if kind.is_file()
                && path
                    .extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| {
                        ["ttf", "otf", "ttc", "otc"].contains(&ext.to_ascii_lowercase().as_str())
                    })
            {
                output.push(path);
            }
        }
    }

    fn family(face: &ttf_parser::Face<'_>) -> Option<String> {
        for id in [
            ttf_parser::name_id::TYPOGRAPHIC_FAMILY,
            ttf_parser::name_id::FAMILY,
        ] {
            let names = || face.names().into_iter().filter(|name| name.name_id == id);
            let value = names()
                .find(|name| name.language_id == 0x409)
                .and_then(|name| name.to_string())
                .or_else(|| names().find_map(|name| name.to_string()));
            if let Some(value) = value.filter(|name| {
                !name.is_empty()
                    && name.len() <= 100
                    && name
                        .chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '.' | '-'))
            }) {
                return Some(value);
            }
        }
        None
    }

    pub(super) fn scan(custom: &[PathBuf], system: &[PathBuf]) -> FontCatalog {
        let mut catalog = bundled_catalog();
        let mut known: BTreeMap<String, &'static str> = catalog
            .entries
            .iter()
            .map(|entry| (entry.family.clone(), entry.source))
            .collect();
        for (roots, source, embed) in [(custom, "应用目录", true), (system, "系统字体", false)]
        {
            let mut files = Vec::new();
            for root in roots {
                font_files(root, &mut files, 0);
            }
            files.sort();
            files.dedup();
            for path in files {
                // Collections use the OS font service. Custom font faces use TTF/OTF files.
                if embed
                    && path
                        .extension()
                        .and_then(|ext| ext.to_str())
                        .is_some_and(|ext| {
                            ["ttc", "otc"].contains(&ext.to_ascii_lowercase().as_str())
                        })
                {
                    continue;
                }
                let Ok(data) = std::fs::read(&path) else {
                    continue;
                };
                for index in 0..ttf_parser::fonts_in_collection(&data).unwrap_or(1) {
                    let Ok(face) = ttf_parser::Face::parse(&data, index) else {
                        continue;
                    };
                    let Some(family) = family(&face) else {
                        continue;
                    };
                    known.entry(family.clone()).or_insert(source);
                    if embed {
                        let weight = face
                            .variation_axes()
                            .into_iter()
                            .find(|axis| axis.tag == ttf_parser::Tag::from_bytes(b"wght"))
                            .map(|axis| format!("{} {}", axis.min_value, axis.max_value))
                            .unwrap_or_else(|| face.weight().to_number().to_string());
                        catalog.css.push_str(&format!(
                            "@font-face{{font-family:\"{family}\";src:url(\"data:font/otf;base64,{}\");font-weight:{weight};font-style:{};font-display:swap;}}",
                            STANDARD.encode(&data), if face.is_italic() { "italic" } else { "normal" }
                        ));
                    }
                }
            }
        }
        for (family, source) in known {
            if !catalog.entries.iter().any(|entry| entry.family == family) {
                catalog.entries.push(FontEntry { family, source });
            }
        }
        catalog
    }

    pub fn discover() -> FontCatalog {
        CATALOG
            .get_or_init(|| {
                let mut custom = Vec::new();
                let mut error = None;
                let directory = match directory() {
                    Ok(directory) => {
                        if let Err(reason) = std::fs::create_dir_all(&directory) {
                            error = Some(format!("创建字体目录失败：{reason}"));
                        }
                        custom.push(directory.clone());
                        Some(directory.display().to_string())
                    }
                    Err(reason) => {
                        error = Some(reason);
                        None
                    }
                };
                if let Ok(executable) = std::env::current_exe() {
                    if let Some(parent) = executable.parent() {
                        custom.push(parent.join("fonts"));
                    }
                }
                let mut catalog = scan(&custom, &system_directories());
                catalog.directory = directory;
                catalog.error = error;
                catalog
            })
            .clone()
    }

    pub fn export_css(document: &crate::document::ProjectDocument) -> String {
        let mut css = CATALOG
            .get()
            .map(|catalog| catalog.css.clone())
            .unwrap_or_default();
        let layout = serde_json::to_string(&document.layout).unwrap_or_default();
        let theme_css = document.layout.paper_typography_css();
        for (family, file) in BUNDLED_FONTS {
            let theme_font = theme_css.contains(family)
                || (matches!(
                    document.layout.paper_theme,
                    crate::document::PaperTheme::Thesis | crate::document::PaperTheme::Official
                )
                    && *family == "Noto Sans CJK SC")
                || (document.layout.paper_theme == crate::document::PaperTheme::NatureArticle
                    && matches!(*family, "Carlito" | "Noto Sans CJK SC"));
            if !theme_font && !document.markdown.contains(family) && !layout.contains(family) {
                continue;
            }
            let path = dioxus::asset_resolver::asset_path(format!("{FONT_DIRECTORY}/{file}"))
                .unwrap_or_else(|_| FONT_DIRECTORY.resolve().join(file));
            // Chromium reads the local font directly and embeds used glyphs in
            // the PDF. Avoid copying multi-megabyte CJK fonts into base64 HTML.
            let path = std::fs::canonicalize(path).or_else(|_error| {
                // cargo test/run does not copy Manganis assets. Desktop
                // bundles use the resolved asset path above.
                #[cfg(debug_assertions)]
                return std::fs::canonicalize(
                    std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
                        .join("assets/fonts")
                        .join(file),
                );
                #[cfg(not(debug_assertions))]
                Err(_error)
            });
            if let Ok(path) = path {
                if let Ok(url) = url::Url::from_file_path(path) {
                    css.push_str(&format!("@font-face{{font-family:\"{family}\";src:url(\"{url}\");font-weight:400;font-style:normal;}}"));
                }
            }
        }
        css
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn reads_font_metadata_and_embeds_custom_fonts_without_installing_them() {
            let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("assets/fonts");
            let custom = scan(std::slice::from_ref(&root), &[]);
            for (family, _) in BUNDLED_FONTS {
                assert!(custom.entries.iter().any(|entry| entry.family == *family));
            }
            assert_eq!(custom.css.matches("@font-face").count(), 3);
            assert!(custom.css.contains("data:font/otf;base64,"));
            let system = scan(&[], &[root]);
            assert!(system.css.is_empty());
        }
    }
}

#[cfg(feature = "desktop")]
pub use desktop::{discover, export_css};
