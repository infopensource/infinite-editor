use super::save_library;
use super::views::ToolIcon;
use crate::document::{LayoutDocument, Orientation, PageMargins, PaperMode, PaperSettings};
use dioxus::prelude::*;
use dioxus_primitives::dialog::{DialogContent, DialogRoot, DialogTitle};
use serde::{Deserialize, Serialize};

const STORAGE_KEY: &str = "infinite-editor.paper-presets.v1";
const MAX_PRESETS: usize = 32;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct PaperPreset {
    pub name: String,
    pub paper: PaperSettings,
    pub margins: PageMargins,
}

impl PaperPreset {
    fn validate(&self) -> Result<(), String> {
        let mut layout = LayoutDocument {
            paper: self.paper.clone(),
            margins: self.margins.clone(),
            ..Default::default()
        };
        let warnings = layout.validate_and_normalize()?;
        if !warnings.is_empty() {
            return Err("页边距过大，请减小页边距或增大纸张尺寸".into());
        }
        if layout.paper != self.paper || layout.margins != self.margins {
            return Err("纸张尺寸须为 80–2000 mm，页边距不能为负数".into());
        }
        Ok(())
    }

    fn validate_saved(&self) -> Result<(), String> {
        if self.name.trim().is_empty() || self.name.chars().count() > 40 {
            return Err("请输入 1–40 字的预设名称".into());
        }
        self.validate()
    }
}

#[derive(Clone, PartialEq)]
struct Draft {
    name: String,
    mode: PaperMode,
    orientation: Orientation,
    // Keep incomplete numeric input intact until Save/Apply validates it.
    numbers: [String; 6],
}

impl Draft {
    fn from_preset(preset: &PaperPreset) -> Self {
        Self {
            name: preset.name.clone(),
            mode: preset.paper.mode,
            orientation: preset.paper.orientation,
            numbers: [
                preset.paper.width_mm,
                preset.paper.height_mm,
                preset.margins.top_mm,
                preset.margins.right_mm,
                preset.margins.bottom_mm,
                preset.margins.left_mm,
            ]
            .map(|value| value.to_string()),
        }
    }

    fn preset(&self) -> Result<PaperPreset, String> {
        let mut values = [0.0_f32; 6];
        for (index, source) in self.numbers.iter().enumerate() {
            values[index] = source
                .parse::<f32>()
                .map_err(|_| "请填写有效的尺寸和页边距")?;
        }
        let preset = PaperPreset {
            name: self.name.trim().to_string(),
            paper: PaperSettings {
                mode: self.mode,
                orientation: self.orientation,
                width_mm: values[0],
                height_mm: values[1],
            },
            margins: PageMargins {
                top_mm: values[2],
                right_mm: values[3],
                bottom_mm: values[4],
                left_mm: values[5],
            },
        };
        preset.validate()?;
        Ok(preset)
    }
}

#[component]
pub(super) fn QuickPaper(layout: LayoutDocument, on_apply: EventHandler<PaperPreset>) -> Element {
    let mut error = use_signal(String::new);
    let current = PaperPreset {
        name: String::new(),
        paper: layout.paper,
        margins: layout.margins,
    };
    let mode = current.paper.mode;
    let width = current.paper.width_mm;
    let height = current.paper.height_mm;
    let mut dimensions = use_signal(|| [width.to_string(), height.to_string()]);
    use_effect(use_reactive!(|(width, height)| {
        dimensions.set([width.to_string(), height.to_string()]);
        error.set(String::new());
    }));
    let update = move |next: PaperPreset| match next.validate() {
        Ok(()) => {
            error.set(String::new());
            on_apply.call(next);
        }
        Err(message) => error.set(message),
    };
    rsx! {
        div { class: "ribbon-group paper-layout-group",
            div { class: "group-main paper-layout-main",
                div { class: "paper-mode-actions",
                    for choice in [PaperMode::A4, PaperMode::A5, PaperMode::Custom, PaperMode::Seamless] {
                        button { class: "ribbon-tool", aria_pressed: mode == choice,
                            onclick: {
                                let current = current.clone();
                                let mut update = update;
                                move |_| {
                                    let mut next = current.clone();
                                    next.paper.mode = choice;
                                    update(next);
                                }
                            },
                            ToolIcon { icon: match choice {
                                PaperMode::A4 => "page", PaperMode::A5 => "A5",
                                PaperMode::Custom => "custom", PaperMode::Seamless => "flow",
                            } }
                            "{choice.label()}"
                        }
                    }
                }
                if mode == PaperMode::Custom {
                    div { class: "paper-custom-size",
                        for (index, label) in ["宽", "高"].into_iter().enumerate() {
                            label { class: "paper-size-label", r#for: "size-{index}", "{label} mm" }
                            input { class: "paper-size-input", id: "size-{index}", r#type: "number",
                                min: crate::config::MIN_CUSTOM_PAPER_MM, max: crate::config::MAX_CUSTOM_PAPER_MM, step: "0.1",
                                value: dimensions.read()[index].clone(),
                                oninput: move |event| dimensions.write()[index] = event.value(),
                                onchange: {
                                    let current = current.clone();
                                    move |event: FormEvent| {
                                        let mut next = Draft::from_preset(&current);
                                        next.numbers[index] = event.value();
                                        match next.preset() {
                                            Ok(preset) => { error.set(String::new()); on_apply.call(preset); }
                                            Err(message) => {
                                                dimensions.write()[index] = [width, height][index].to_string();
                                                error.set(message);
                                            }
                                        }
                                    }
                                },
                            }
                        }
                    }
                }
            }
            div { class: "group-title", role: "status", if error.read().is_empty() { "纸张与分页" } else { "{error}" } }
        }
    }
}

#[component]
pub(super) fn PaperPresets(layout: LayoutDocument, on_apply: EventHandler<PaperPreset>) -> Element {
    let mut library = use_signal(Vec::<PaperPreset>::new);
    let mut loaded = use_signal(|| false);
    let mut visible = use_signal(|| false);
    let mut message = use_signal(String::new);
    let mut busy = use_signal(|| false);
    let mut editing = use_signal(|| None::<String>);
    let mut draft = use_signal(|| {
        Draft::from_preset(&PaperPreset {
            name: String::new(),
            paper: layout.paper.clone(),
            margins: layout.margins.clone(),
        })
    });
    use_effect(move || {
        spawn(async move {
            let result = document::eval(&format!(
                "try {{ return localStorage.getItem('{STORAGE_KEY}') || '[]'; }} catch (_) {{ return '[]'; }}"
            )).join::<String>().await;
            match result {
                Ok(source) if source.len() <= 65536 => {
                    match serde_json::from_str::<Vec<PaperPreset>>(&source) {
                        Ok(stored) => {
                            let mut names = std::collections::BTreeSet::new();
                            library.set(
                                stored
                                    .into_iter()
                                    .filter(|preset| {
                                        preset.validate_saved().is_ok()
                                            && names.insert(preset.name.clone())
                                    })
                                    .take(MAX_PRESETS)
                                    .collect(),
                            );
                        }
                        Err(_) => message.set("已保存的预设无法读取".into()),
                    }
                }
                _ => message.set("无法读取本地预设".into()),
            }
            loaded.set(true);
        });
    });
    let current = PaperPreset {
        name: String::new(),
        paper: layout.paper,
        margins: layout.margins,
    };
    let selected = library
        .read()
        .iter()
        .find(|item| item.paper == current.paper && item.margins == current.margins)
        .map(|item| item.name.clone())
        .unwrap_or_default();
    let current_for_new = current.clone();

    rsx! {
        div { class: "ribbon-group paper-presets-group",
            div { class: "group-main paper-presets-main",
                if !library.read().is_empty() {
                    select { class: "ribbon-select",
                        aria_label: "纸张与布局预设", disabled: !loaded(), value: selected.clone(),
                        onchange: move |event| {
                            if let Some(preset) = library.peek().iter().find(|item| item.name == event.value()).cloned() {
                                on_apply.call(preset);
                            }
                        },
                        option { value: "", disabled: true, selected: selected.is_empty(), "我的预设" }
                        for preset in library.read().iter() {
                            option { key: "{preset.name}", value: "{preset.name}", selected: selected == preset.name, "{preset.name}" }
                        }
                    }
                }
                button { class: if library.read().is_empty() { "ribbon-tool" } else { "ribbon-tool horizontal" }, r#type: "button", disabled: !loaded(),
                    onclick: move |_| {
                        draft.set(Draft::from_preset(&current));
                        editing.set(None);
                        message.set(String::new());
                        visible.set(true);
                    },
                    ToolIcon { icon: "settings" } "页面设置…"
                }
            }
            div { class: "group-title", "边距与预设" }
        }
        DialogRoot {
            open: visible(), class: "editor-progress-backdrop",
            on_open_change: move |open: bool| { if !busy() { visible.set(open); } },
            DialogContent { class: "dialog-card paper-presets-dialog",
                header { class: "dialog-header",
                    DialogTitle { "页面设置" }
                    p { "应用布局仅修改当前文档。命名并保存预设后可在其他文档中复用。" }
                }
                div { class: "dialog-body",
                    label { class: "dialog-label", "编辑预设",
                        select { class: "dialog-input", aria_label: "编辑布局预设", value: editing().unwrap_or_default(), disabled: busy(),
                            onchange: move |event| {
                                let name = event.value();
                                let preset = library.peek().iter().find(|item| item.name == name).cloned();
                                if let Some(preset) = preset {
                                    draft.set(Draft::from_preset(&preset));
                                    editing.set(Some(name));
                                } else {
                                    draft.set(Draft::from_preset(&current_for_new));
                                    editing.set(None);
                                }
                                message.set(String::new());
                            },
                            option { value: "", "从当前文档新建" }
                            for preset in library.read().iter() {
                                option { key: "{preset.name}", value: "{preset.name}", "{preset.name}" }
                            }
                        }
                    }
                    label { class: "dialog-label", "预设名称",
                        input { class: "dialog-input", aria_label: "布局预设名称", maxlength: 40,
                            placeholder: "例如：A4 横向报告", value: draft.read().name.clone(), disabled: busy(),
                            oninput: move |event| draft.write().name = event.value(),
                        }
                    }
                    div { class: "paper-preset-fields",
                        label { class: "dialog-label", "纸张",
                            select { class: "dialog-input", aria_label: "预设纸张模式", value: format!("{:?}", draft.read().mode), disabled: busy(),
                                onchange: move |event| {
                                    draft.write().mode = match event.value().as_str() {
                                        "A5" => PaperMode::A5, "Custom" => PaperMode::Custom,
                                        "Seamless" => PaperMode::Seamless, _ => PaperMode::A4,
                                    };
                                },
                                for mode in [PaperMode::A4, PaperMode::A5, PaperMode::Custom, PaperMode::Seamless] {
                                    option { value: format!("{mode:?}"), selected: draft.read().mode == mode, "{mode.label()}" }
                                }
                            }
                        }
                        label { class: "dialog-label", "方向",
                            select { class: "dialog-input", aria_label: "预设纸张方向",
                                value: if draft.read().orientation == Orientation::Portrait { "portrait" } else { "landscape" },
                                disabled: busy() || draft.read().mode == PaperMode::Seamless,
                                onchange: move |event| draft.write().orientation = if event.value() == "landscape" { Orientation::Landscape } else { Orientation::Portrait },
                                option { value: "portrait", selected: draft.read().orientation == Orientation::Portrait, "纵向" }
                                option { value: "landscape", selected: draft.read().orientation == Orientation::Landscape, "横向" }
                            }
                        }
                        for (index, label) in ["宽度 (mm)", "高度 (mm)", "上边距 (mm)", "右边距 (mm)", "下边距 (mm)", "左边距 (mm)"].into_iter().enumerate() {
                            label { class: "dialog-label", "{label}",
                                input { class: "dialog-input", r#type: "number", aria_label: label,
                                    min: if index < 2 { 80 } else { 0 }, max: 2000, step: "0.1",
                                    value: if index < 2 && draft.read().mode == PaperMode::A4 { ["210", "297"][index].to_string() }
                                        else if index < 2 && draft.read().mode == PaperMode::A5 { ["148", "210"][index].to_string() }
                                        else { draft.read().numbers[index].clone() },
                                    disabled: busy() || draft.read().mode == PaperMode::Seamless || (index < 2 && draft.read().mode != PaperMode::Custom),
                                    oninput: move |event| draft.write().numbers[index] = event.value(),
                                }
                            }
                        }
                    }
                    if draft.read().mode == PaperMode::Seamless {
                        p { class: "paper-preset-note", "无缝模式像 Markdown 预览一样随编辑区宽度连续排版；纸张方向和页边距在固定纸张模式下生效。" }
                    }
                    if !message.read().is_empty() {
                        p { class: "paper-preset-note", role: "status", "{message}" }
                    }
                }
                div { class: "preset-library-actions",
                    button { class: "dialog-btn discard", r#type: "button", disabled: busy() || editing().is_none(),
                        onclick: move |_| {
                            let Some(name) = editing() else { return; };
                            let mut next = library();
                            next.retain(|preset| preset.name != name);
                            busy.set(true);
                            spawn(async move {
                                match save_library(STORAGE_KEY, &next).await {
                                    Ok(()) => { library.set(next); editing.set(None); message.set("已删除预设，当前文档布局保留".into()); }
                                    Err(error) => message.set(error),
                                }
                                busy.set(false);
                            });
                        }, "删除预设"
                    }
                    button { class: "dialog-btn", r#type: "button", disabled: busy(),
                        onclick: move |_| {
                            let preset = match draft.read().preset().and_then(|preset| { preset.validate_saved()?; Ok(preset) }) {
                                Ok(preset) => preset, Err(error) => { message.set(error); return; }
                            };
                            let original = editing();
                            let mut next = library();
                            if next.iter().any(|item| item.name == preset.name && Some(&item.name) != original.as_ref()) {
                                message.set("已有同名预设，请使用其他名称".into()); return;
                            }
                            if let Some(index) = next.iter().position(|item| Some(&item.name) == original.as_ref()) {
                                next[index] = preset.clone();
                            } else if next.len() < MAX_PRESETS { next.push(preset.clone()); }
                            else { message.set("最多保存 32 个预设，请先删除一个".into()); return; }
                            busy.set(true);
                            spawn(async move {
                                match save_library(STORAGE_KEY, &next).await {
                                    Ok(()) => { library.set(next); editing.set(Some(preset.name)); message.set("已保存，可从布局栏选择应用".into()); }
                                    Err(error) => message.set(error),
                                }
                                busy.set(false);
                            });
                        }, "保存预设"
                    }
                }
                footer { class: "dialog-footer",
                    button { class: "dialog-btn", r#type: "button", disabled: busy(), onclick: move |_| visible.set(false), "关闭" }
                    button { class: "dialog-btn primary", r#type: "button", disabled: busy(),
                        onclick: move |_| match draft.read().preset() {
                            Ok(preset) => { on_apply.call(preset); visible.set(false); }
                            Err(error) => message.set(error),
                        }, "应用布局"
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presets_round_trip_with_orientation_and_independent_margins() {
        let preset = PaperPreset {
            name: "横向报告".into(),
            paper: PaperSettings {
                mode: PaperMode::Custom,
                width_mm: 180.0,
                height_mm: 260.0,
                orientation: Orientation::Landscape,
            },
            margins: PageMargins {
                top_mm: 12.0,
                right_mm: 15.0,
                bottom_mm: 18.0,
                left_mm: 21.0,
            },
        };
        let restored: PaperPreset =
            serde_json::from_str(&serde_json::to_string(&preset).unwrap()).unwrap();
        assert!(restored == preset);
        restored.validate_saved().unwrap();
        assert_eq!(restored.paper.resolved_width_mm(), Some(260.0));
    }

    #[test]
    fn invalid_dimensions_and_margins_cannot_be_saved() {
        let layout = LayoutDocument::default();
        let mut draft = Draft::from_preset(&PaperPreset {
            name: "测试".into(),
            paper: layout.paper,
            margins: layout.margins,
        });
        draft.numbers[0] = String::new();
        assert!(draft.preset().is_err());
        draft.numbers[0] = "NaN".into();
        assert!(draft.preset().is_err());
        draft.numbers[0] = "210".into();
        draft.numbers[3] = "200".into();
        assert!(draft.preset().is_err());
    }
}
