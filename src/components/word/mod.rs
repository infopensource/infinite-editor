//! Word-style workspace composed from editor, chrome and file modules.
mod chrome;
mod dialogs;
mod editor;
mod files;
mod platform;
mod plugins;
mod workspace;

pub(crate) use chrome::FontResources;
pub use workspace::WordWorkspace;
