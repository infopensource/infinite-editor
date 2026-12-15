//! Reusable document dialogs and settings templates.
mod insert;
mod open_document;
mod page_furniture;
mod text_insert;
mod unsaved_changes;
mod warning;

pub(super) use insert::{InsertDialog, InsertKind};
pub(super) use open_document::OpenDocumentDialog;
pub(super) use page_furniture::PageFurnitureDialogTemplate;
pub(super) use unsaved_changes::{UnsavedAction, UnsavedChangesDialog};
pub(super) use warning::WarningAlert;
