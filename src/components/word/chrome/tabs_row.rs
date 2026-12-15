use dioxus::prelude::*;

use super::RibbonTab;

#[component]
pub fn TabsRow(
    active_tab: RibbonTab,
    in_table: bool,
    expanded: bool,
    on_switch: EventHandler<RibbonTab>,
) -> Element {
    rsx! {
        nav { class: "tabs-row",
            for tab in RibbonTab::all() {
                if tab != RibbonTab::Table || in_table {
                button {
                    aria_expanded: if tab != RibbonTab::File { Some(expanded && active_tab == tab) } else { None },
                    title: if tab == RibbonTab::File { "文件" } else if expanded && active_tab == tab { "点击收起工具区" } else { "点击展开工具区" },
                    aria_pressed: active_tab == tab,
                    class: if active_tab == tab { "tab-item active" } else { "tab-item" },
                    onclick: move |_| on_switch.call(tab),
                    "{tab.label()}"
                }
                }
            }
        }
    }
}
