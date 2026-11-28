//! Plugin host and desktop capability adapters.
#[cfg(feature = "desktop")]
mod credentials;
#[cfg(feature = "desktop")]
mod files;
mod host;
#[cfg(feature = "desktop")]
mod process;

pub(super) use host::PluginHost;
