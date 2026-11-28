use crate::components::WordWorkspace;
use dioxus::prelude::*;

#[component]
pub fn Home() -> Element {
    rsx! {
        WordWorkspace {}
    }
}
