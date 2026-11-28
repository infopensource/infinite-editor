use dioxus::prelude::*;

#[component]
pub fn FontResources() -> Element {
    #[allow(unused_mut)]
    let mut catalog = use_signal(crate::fonts::bundled_catalog);
    #[cfg(feature = "desktop")]
    use_resource(move || async move {
        if let Ok(discovered) =
            super::super::platform::background::run(crate::fonts::discover).await
        {
            catalog.set(discovered);
        }
    });
    use_effect(move || {
        let json = serde_json::to_string(&*catalog.read()).unwrap_or_default();
        let _ = document::eval(&format!("window.__infiniteFontCatalog = {json}; window.InfiniteFontPicker?.setCatalog(window.__infiniteFontCatalog);"));
    });
    let css = format!("{}{}", crate::fonts::bundled_css(), catalog.read().css);
    rsx! { style { id: "application-font-faces", "{css}" } }
}

#[component]
pub(crate) fn FontGroup(on_action: EventHandler<String>) -> Element {
    rsx! {
        div { class: "ribbon-group", role: "group", aria_label: "字体与字号",
            div { class: "font-controls",
                label { class: "font-field",
                    span { "字体" }
                    div { class: "font-combobox", "data-font-picker": "true",
                        input {
                            id: "ribbon-font-family", class: "font-family-input", r#type: "text",
                            role: "combobox", aria_label: "字体", aria_autocomplete: "list", aria_expanded: "false",
                            aria_controls: "ribbon-font-options", autocomplete: "off",
                            title: "选择或输入字体名称", placeholder: "默认", "data-font-control": "font_family",
                            onchange: move |event| on_action.call(format!("font_family:{}", event.value())),
                        }
                        button { class: "font-dropdown-toggle", r#type: "button", tabindex: "-1",
                            aria_label: "展开字体列表", "data-font-toggle": "true", "▾"
                        }
                    }
                }
                label { class: "font-field",
                    span { "字号" }
                    input {
                        id: "ribbon-font-size", class: "font-size-input", r#type: "number",
                        list: "ribbon-font-sizes", min: "1", max: "512", step: "0.5",
                        aria_label: "字号（磅）", title: "字号（磅，1–512）",
                        placeholder: "默认", "data-font-control": "font_size",
                        onchange: move |event| on_action.call(format!("font_size:{}", event.value())),
                    }
                }
                datalist { id: "ribbon-font-sizes",
                    for size in [8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72] {
                        option { value: "{size}" }
                    }
                }
            }
            div { class: "group-title", "字体与字号" }
        }
    }
}
