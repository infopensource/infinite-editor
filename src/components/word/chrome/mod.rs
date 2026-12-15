//! Window controls, ribbon and status bar.
mod font_controls;
mod paper_presets;
mod paper_themes;
mod resize_handles;
mod ribbon;
mod status_bar;
mod tabs_row;
mod title_bar;
mod views;

pub(crate) use font_controls::FontResources;
pub(super) use paper_presets::PaperPreset;
pub(super) use paper_themes::use_paper_theme_library;
pub(super) use resize_handles::ResizeHandles;
pub(super) use ribbon::RibbonPanel;
pub(super) use status_bar::StatusBar;
pub(super) use tabs_row::TabsRow;
pub(super) use title_bar::TitleBar;
pub(super) use views::EditorView;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RibbonTab {
    File,
    Home,
    Insert,
    Table,
    Layout,
    Theme,
    View,
}

impl RibbonTab {
    pub fn all() -> [RibbonTab; 7] {
        [
            RibbonTab::File,
            RibbonTab::Home,
            RibbonTab::Insert,
            RibbonTab::Theme,
            RibbonTab::Layout,
            RibbonTab::View,
            RibbonTab::Table,
        ]
    }

    pub fn label(self) -> &'static str {
        match self {
            RibbonTab::File => "文件",
            RibbonTab::Home => "开始",
            RibbonTab::Insert => "插入",
            RibbonTab::Table => "表格",
            RibbonTab::Layout => "布局",
            RibbonTab::Theme => "排版",
            RibbonTab::View => "视图",
        }
    }
}

/// Save the library before updating the UI, including on quota or access errors.
async fn save_library<T: serde::Serialize>(key: &str, items: &[T]) -> Result<(), String> {
    let data = serde_json::to_string(items).map_err(|error| error.to_string())?;
    let key = serde_json::json!(key);
    let value = serde_json::json!(data);
    super::platform::javascript::eval_reply::<()>(&format!("localStorage.setItem({key}, {value});"))
        .await
        .map_err(|_| "无法保存，请检查本地存储权限和剩余空间".to_string())
}
