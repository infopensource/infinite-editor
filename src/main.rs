// The dioxus prelude contains a ton of common items used in dioxus apps. It's a good idea to import wherever you
// need dioxus
use dioxus::prelude::*;

use views::Home;

/// Define a components module that contains all shared components for our app.
mod components;
mod config;
#[cfg(feature = "desktop")]
mod settings;
mod document;
mod engine;
mod export;
#[cfg(feature = "desktop")]
mod import;
mod storage;
mod styling;
mod theme;
/// Define a views module that contains the UI for all Layouts and Routes for our app.
mod views;

/// The Route enum is used to define the structure of internal routes in our app. All route enums need to derive
/// the [`Routable`] trait, which provides the necessary methods for the router to work.
/// 
/// Each variant represents a different URL pattern that can be matched by the router. If that pattern is matched,
/// the components for that route will be rendered.
#[derive(Debug, Clone, Routable, PartialEq)]
#[rustfmt::skip]
enum Route {
    #[route("/")]
    Home {},
}

// We can import assets in dioxus with the `asset!` macro. This macro takes a path to an asset relative to the crate root.
// The macro returns an `Asset` type that will display as the path to the asset in the browser or a local path in desktop bundles.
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
    let profile = settings::path().expect("无法确定应用配置目录").with_file_name("webview");
    std::fs::create_dir_all(&profile).expect("无法创建应用数据目录");
    let desktop_config = dioxus::desktop::Config::default()
        .with_data_directory(profile)
        .with_menu(None)
        // Keep native close requests alive until the workspace confirms exit.
        .with_close_behaviour(dioxus::desktop::WindowCloseBehaviour::WindowHides)
        .with_window(
            dioxus::desktop::WindowBuilder::new()
                .with_inner_size(dioxus::desktop::LogicalSize::new(1440.0, 900.0))
                .with_min_inner_size(dioxus::desktop::LogicalSize::new(1100.0, 700.0))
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

/// App is the main component of our app. Components are the building blocks of dioxus apps. Each component is a function
/// that takes some props and returns an Element. In this case, App takes no props because it is the root of our app.
///
/// Components should be annotated with `#[component]` to support props, better error messages, and autocomplete
#[component]
fn App() -> Element {
    // The `rsx!` macro lets us define HTML inside of rust. It expands to an Element with all of our HTML inside.
    rsx! {
        // In addition to element and text (which we will see later), rsx can contain other components. In this case,
        // we are using the `document::Link` component to add a link to our favicon and main CSS file into the head of our app.
        dioxus::document::Link { rel: "icon", href: FAVICON }
        dioxus::document::Link { rel: "stylesheet", href: MATH_CSS }
        dioxus::document::Script { src: EDITOR_JS }
        dioxus::document::Script { src: PLUGINS_JS }
        dioxus::document::Script { src: WYSIWYG_JS }
        dioxus::document::Script { src: MATH_JS }
        dioxus::document::Script { src: DOCUMENT_RENDERER_JS }
        style { "{styling::APP_CSS}" }

        // The router component renders the route enum we defined above. It will handle synchronization of the URL and render
        // the layouts and components for the active route.
        Router::<Route> {}
    }
}
