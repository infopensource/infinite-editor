//! Reusable document dialogs and settings templates.
mod open_document;
mod page_furniture;
mod unsaved_changes;
mod warning;

pub(super) use open_document::OpenDocumentDialog;
pub(super) use page_furniture::PageFurnitureDialogTemplate;
pub(super) use unsaved_changes::{UnsavedAction, UnsavedChangesDialog};
pub(super) use warning::WarningAlert;
