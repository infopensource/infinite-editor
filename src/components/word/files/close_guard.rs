use dioxus::prelude::*;

pub(crate) fn close_window() {
    #[cfg(feature = "desktop")]
    {
        let window = dioxus::desktop::window();
        window.set_close_behavior(dioxus::desktop::WindowCloseBehaviour::WindowCloses);
        window.close();
    }
}

pub(crate) fn use_window_close(#[allow(unused_variables)] request: Callback<()>) {
    #[cfg(feature = "desktop")]
    {
        let mut requested = use_signal(|| false);
        dioxus::desktop::use_wry_event_handler(move |event, _| {
            if matches!(
                event,
                dioxus::desktop::tao::event::Event::WindowEvent {
                    event: dioxus::desktop::WindowEvent::CloseRequested,
                    ..
                }
            ) {
                requested.set(true);
            }
        });
        // WindowHides takes effect after the native event handler returns.
        use_effect(move || {
            if requested() {
                requested.set(false);
                dioxus::desktop::window().set_visible(true);
                request.call(());
            }
        });
    }
}
