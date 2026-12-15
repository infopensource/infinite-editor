mod model;
mod paper_theme;
pub use paper_theme::{CustomPaperTheme, PaperTheme, MAX_SAVED_THEMES, MAX_THEME_BYTES};
pub mod package;
pub(crate) mod render;
mod resources;

pub use model::{
    LayoutDocument, NoteKind, Orientation, PackageContents, PageFurnitureSettings, PageMargins,
    PaperMode, PaperSettings, ProjectDocument,
};
#[cfg(feature = "desktop")]
pub use model::{PageField, PageRegion, PageTextMark};
pub use resources::ResourceBundle;
