use dioxus::prelude::*;

use views::Home;

mod components;
mod config;
mod document;
mod engine;
mod export;
mod fonts;
#[cfg(feature = "desktop")]
mod import;
#[cfg(feature = "desktop")]
mod settings;
mod storage;
mod styling;
mod theme;
mod views;

#[derive(Debug, Clone, Routable, PartialEq)]
#[rustfmt::skip]
enum Route {
    #[route("/")]
    Home {},
}

const FAVICON: Asset = asset!("/assets/favicon.ico");
const EDITOR_JS: Asset = asset!("/assets/editor.bundle.js");
const PLUGINS_JS: Asset = asset!("/assets/plugins.bundle.js");
const WYSIWYG_JS: Asset = asset!("/assets/wysiwyg.bundle.js");
const MATH_JS: Asset = asset!("/assets/math.bundle.js");
const MATH_CSS: Asset = asset!("/assets/math.bundle.css");
const DOCUMENT_RENDERER_JS: Asset = asset!("/assets/document_renderer.js");

#[cfg(feature = "desktop")]
fn main() {
    // Match the Linux desktop entry so taskbars can resolve the application icon.
    #[cfg(target_os = "linux")]
    gtk::glib::set_prgname(Some("infinite-editor"));

    // RGBA bytes derived from app-icon.png, embedded for desktop window icons.
    let icon = dioxus::desktop::tao::window::Icon::from_rgba(
        include_bytes!("../assets/app-icon.rgba").to_vec(),
        128,
        128,
    )
    .expect("embedded app icon must contain 128 × 128 RGBA pixels");
    let profile = settings::path()
        .expect("无法确定应用配置目录")
        .with_file_name("webview");
    std::fs::create_dir_all(&profile).expect("无法创建应用数据目录");
    let desktop_config = dioxus::desktop::Config::default()
        .with_data_directory(profile)
        .with_menu(None)
        // Keep native close requests alive until the workspace confirms exit.
        .with_close_behaviour(dioxus::desktop::WindowCloseBehaviour::WindowHides)
        .with_window(
            dioxus::desktop::WindowBuilder::new()
                .with_inner_size(dioxus::desktop::LogicalSize::new(1000.0, 680.0))
                .with_min_inner_size(dioxus::desktop::LogicalSize::new(480.0, 360.0))
                .with_decorations(false)
                .with_resizable(true),
        )
        // with_window replaces the window settings, so set the icon afterwards.
        .with_icon(icon);

    LaunchBuilder::desktop()
        .with_cfg(desktop_config)
        .launch(App);
}

#[cfg(not(feature = "desktop"))]
fn main() {
    dioxus::launch(App);
}

#[component]
fn App() -> Element {
    #[cfg(all(feature = "desktop", target_os = "linux"))]
    use_hook(|| {
        use dioxus::desktop::wry::WebViewExtUnix;
        use webkit2gtk::{SettingsExt, WebViewExt};

        // WebKitGTK's scroll animation falls behind rapid wheel input.
        let view = dioxus::desktop::window().webview.webview();
        if let Some(settings) = view.settings() {
            settings.set_enable_smooth_scrolling(false);
        }
    });

    rsx! {
        dioxus::document::Link { rel: "icon", href: FAVICON }
        dioxus::document::Link { rel: "stylesheet", href: MATH_CSS }
        dioxus::document::Script { src: EDITOR_JS }
        dioxus::document::Script { src: PLUGINS_JS }
        dioxus::document::Script { src: WYSIWYG_JS }
        dioxus::document::Script { src: MATH_JS }
        dioxus::document::Script { src: DOCUMENT_RENDERER_JS }
        style { "{styling::APP_CSS}" }
        components::FontResources {}

        Router::<Route> {}
    }
}
