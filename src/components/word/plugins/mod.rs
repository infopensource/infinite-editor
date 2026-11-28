//! Plugin host and desktop capability adapters.
#[cfg(feature = "desktop")]
mod credentials;
#[cfg(feature = "desktop")]
mod files;
mod host;

pub(super) use host::PluginHost;
