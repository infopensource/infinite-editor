//! File actions, workspace browsing and package access.
pub(super) mod actions;
#[cfg(feature = "desktop")]
pub(super) mod history;
pub(super) mod backstage;
pub(super) mod close_guard;
pub(super) mod explorer;
mod outline;
pub(super) mod package;

pub(super) mod package_browser;
pub(super) mod tabs;
pub(super) mod member_tabs;
pub(super) mod recent;
