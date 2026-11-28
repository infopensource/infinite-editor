//! Editing surfaces, session messages and derived document state.
pub(super) mod analysis;
mod layout;
pub(super) mod prosemirror;
pub(super) mod session;
mod surface;

pub(super) use surface::EditorSurface;

const MARKDOWN_DOCUMENT_BRIDGE_ID: &str = "markdown-document-bridge";
const CLIPBOARD_PASTE_BRIDGE_ID: &str = "clipboard-paste-bridge";
const PAGE_STATUS_BRIDGE_ID: &str = "page-status-bridge";
const SELECTION_STATUS_BRIDGE_ID: &str = "selection-status-bridge";
