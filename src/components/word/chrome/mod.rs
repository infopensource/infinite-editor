//! Window controls, ribbon and status bar.
mod font_controls;
mod resize_handles;
mod ribbon;
mod status_bar;
mod tabs_row;
mod title_bar;

pub(crate) use font_controls::FontResources;
pub(super) use resize_handles::ResizeHandles;
pub(super) use ribbon::RibbonPanel;
pub(super) use status_bar::StatusBar;
pub(super) use tabs_row::TabsRow;
pub(super) use title_bar::TitleBar;

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum RibbonTab {
    File,
    Home,
    Insert,
    Table,
    Layout,
    View,
}

impl RibbonTab {
    pub fn all() -> [RibbonTab; 6] {
        [
            RibbonTab::File,
            RibbonTab::Home,
            RibbonTab::Insert,
            RibbonTab::Table,
            RibbonTab::Layout,
            RibbonTab::View,
        ]
    }

    pub fn label(self) -> &'static str {
        match self {
            RibbonTab::File => "文件",
            RibbonTab::Home => "开始",
            RibbonTab::Insert => "插入",
            RibbonTab::Table => "表格",
            RibbonTab::Layout => "布局",
            RibbonTab::View => "视图",
        }
    }
}
