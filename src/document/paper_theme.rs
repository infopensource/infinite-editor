//! Portable paper styles. Presets change layout only; Markdown stays shared.
use super::model::{LayoutDocument, PageMargins, PaperMode, PaperSettings, TypographySettings};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PaperTheme {
    #[default]
    Original,
    Classic,
    Journal,
    Humanities,
    Thesis,
    PhysicalReview,
    NatureArticle,
    PlosManuscript,
    Official,
    Newspaper,
}

impl PaperTheme {
    pub const ALL: [Self; 10] = [
        Self::Original,
        Self::Official,
        Self::Newspaper,
        Self::Humanities,
        Self::Classic,
        Self::Thesis,
        Self::Journal,
        Self::PhysicalReview,
        Self::NatureArticle,
        Self::PlosManuscript,
    ];

    pub fn key(self) -> &'static str {
        match self {
            Self::Original => "original",
            Self::Official => "official",
            Self::Newspaper => "newspaper",
            Self::Classic => "classic",
            Self::Journal => "journal",
            Self::Humanities => "humanities",
            Self::Thesis => "thesis",
            Self::PhysicalReview => "physical-review",
            Self::NatureArticle => "nature-article",
            Self::PlosManuscript => "plos-manuscript",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Original => "日常文档",
            Self::Official => "公文",
            Self::Newspaper => "新闻报纸",
            Self::Classic => "学术论文",
            Self::Journal => "现代期刊",
            Self::Humanities => "人文社科",
            Self::Thesis => "学位论文",
            Self::PhysicalReview => "Physical Review 风格",
            Self::NatureArticle => "Nature 风格",
            Self::PlosManuscript => "PLOS ONE 审稿风格",
        }
    }

    pub fn description(self) -> &'static str {
        match self {
            Self::Original => "恢复默认纸张与正文排版",
            Self::Official => "居中标题 · 朱红分隔线 · 双字缩进",
            Self::Newspaper => "通栏标题 · 双栏正文 · 首字下沉",
            Self::Classic => "衬线正文 · 居中标题 · 紧凑摘要",
            Self::Journal => "无衬线正文 · 分节细线 · 清晰层级",
            Self::Humanities => "宽行距 · 首行缩进 · 克制留白",
            Self::Thesis => "宋体风格 · 黑体标题 · 中文摘要",
            Self::PhysicalReview => "紧凑衬线 · 居中标题 · 小型大写分节",
            Self::NatureArticle => "衬线主标题 · 无衬线分节 · 摘要引导段",
            Self::PlosManuscript => "双倍行距 · 左对齐 · 审稿留白",
        }
    }

    pub fn specification(self) -> &'static str {
        match self {
            Self::Original => "默认排版",
            Self::Official => "A4 / 16 pt / 1.75 倍",
            Self::Newspaper => "A4 / 11 pt / 双栏",
            Self::Classic => "A4 / 11 pt / 1.5 倍",
            Self::Journal => "A4 / 10.5 pt / 1.5 倍",
            Self::Humanities => "A4 / 12 pt / 1.8 倍",
            Self::Thesis => "A4 / 12 pt / 1.75 倍",
            Self::PhysicalReview => "Letter / 10.5 pt / 1.35 倍",
            Self::NatureArticle => "A4 / 11 pt / 1.45 倍",
            Self::PlosManuscript => "A4 / 12 pt / 双倍行距",
        }
    }

    pub fn class(self) -> String {
        if self == Self::Original {
            String::new()
        } else {
            format!("paper-theme paper-theme-{}", self.key())
        }
    }

    pub fn apply(self, layout: &mut LayoutDocument) {
        layout.paper_theme = self;
        layout.custom_paper_theme = None;
        layout.paper = PaperSettings::default();
        layout.margins = PageMargins::default();
        layout.typography = TypographySettings::default();
        if self == Self::Original {
            return;
        }
        layout.paper.mode = PaperMode::A4;
        let (font, size, line, spacing, vertical, horizontal) = match self {
            Self::Official => ("Noto Serif CJK SC", 16.0, 1.75, 0.0, 35.0, 27.0),
            Self::Newspaper => ("Georgia", 11.0, 1.55, 7.0, 19.0, 18.0),
            Self::Classic => ("Noto Serif CJK SC", 11.0, 1.5, 6.0, 25.0, 25.0),
            Self::Journal => ("Carlito", 10.5, 1.5, 6.0, 23.0, 22.0),
            Self::Humanities => ("Georgia", 12.0, 1.8, 5.0, 26.0, 28.0),
            Self::Thesis => ("Noto Serif CJK SC", 12.0, 1.75, 0.0, 25.4, 30.0),
            Self::PhysicalReview => ("Times New Roman", 10.5, 1.35, 5.0, 20.0, 26.0),
            Self::NatureArticle => ("Georgia", 11.0, 1.45, 7.0, 22.0, 25.0),
            Self::PlosManuscript => ("Times New Roman", 12.0, 2.0, 9.0, 25.4, 25.4),
            Self::Original => unreachable!(),
        };
        if self == Self::PhysicalReview {
            layout.paper.mode = PaperMode::Custom;
            layout.paper.width_mm = 215.9;
            layout.paper.height_mm = 279.4;
        }
        layout.typography.body_font = font.into();
        layout.typography.body_font_size_pt = size;
        layout.typography.line_height = line;
        layout.typography.paragraph_spacing_pt = spacing;
        layout.margins = PageMargins {
            top_mm: vertical,
            bottom_mm: vertical,
            left_mm: horizontal,
            right_mm: horizontal,
        };
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn imported_theme_is_validated_and_survives_document_round_trip() {
        let resource = include_bytes!("../../examples/themes/field-notes.ietheme");
        let theme = CustomPaperTheme::parse(resource).unwrap();
        let mut layout = LayoutDocument::default();
        theme.apply(&mut layout).unwrap();
        assert_eq!(layout.paper_language(), "en");
        assert!(layout
            .paper_typography_css()
            .contains("--paper-title-size:24pt"));
        let encoded = toml::to_string(&layout).unwrap();
        let reopened: LayoutDocument = toml::from_str(&encoded).unwrap();
        assert_eq!(reopened, layout);
        PaperTheme::Classic.apply(&mut layout);
        assert!(layout.custom_paper_theme.is_none());

        for invalid in [
            "version = 2\nid = 'a'\nname = 'Unknown'",
            "version = 1\nid = 'a'\nname = 'CSS'\n[style]\ncss = 'p{}'",
            "version = 1\nid = 'a'\nname = 'Invalid'\n[style]\nbody_size_pt = 1000",
            "version = 1\nid = 'a'\nname = 'Invalid'\n[style]\naccent = 'red;background:url(evil)'",
        ] {
            assert!(CustomPaperTheme::parse(invalid.as_bytes()).is_err());
        }
    }

    #[test]
    fn presets_are_portable_valid_layouts_and_old_files_keep_original_style() {
        assert_eq!(
            toml::from_str::<LayoutDocument>("").unwrap().paper_theme,
            PaperTheme::Original
        );
        for theme in PaperTheme::ALL {
            let mut layout = LayoutDocument::default();
            theme.apply(&mut layout);
            layout.validate_and_normalize().unwrap();
            let encoded = toml::to_string(&layout).unwrap();
            assert_eq!(toml::from_str::<LayoutDocument>(&encoded).unwrap(), layout);
        }
    }
}

pub const MAX_THEME_BYTES: u64 = 16 * 1024;
pub const MAX_SAVED_THEMES: usize = 24;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CustomPaperTheme {
    pub version: u16,
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub style: ThemeStyle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ThemeStyle {
    paper: ThemePaper,
    language: ThemeLanguage,
    font: ThemeFont,
    heading_font: ThemeFont,
    body_size_pt: f32,
    line_height: f32,
    paragraph_spacing_pt: f32,
    margin_mm: f32,
    /// Optional clockwise overrides in millimetres, starting at the top.
    #[serde(skip_serializing_if = "Option::is_none")]
    margins_mm: Option<[f32; 4]>,
    title_size_pt: f32,
    section_size_pt: f32,
    body_indent_em: f32,
    title_alignment: ThemeAlignment,
    section_alignment: ThemeAlignment,
    abstract_alignment: ThemeAlignment,
    abstract_style: AbstractStyle,
    abstract_label: String,
    section_rule: bool,
    hyphenation: bool,
    accent: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ThemePaper {
    A4,
    A5,
    Letter,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ThemeLanguage {
    English,
    Chinese,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ThemeFont {
    Times,
    Georgia,
    Sans,
    CjkSerif,
    CjkSans,
}

impl ThemeFont {
    fn family(self) -> &'static str {
        match self {
            Self::Times => "Times New Roman",
            Self::Georgia => "Georgia",
            Self::Sans => "Carlito",
            Self::CjkSerif => "Noto Serif CJK SC",
            Self::CjkSans => "Noto Sans CJK SC",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum ThemeAlignment {
    Start,
    Center,
}

impl ThemeAlignment {
    fn css(self) -> &'static str {
        match self {
            Self::Start => "start",
            Self::Center => "center",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum AbstractStyle {
    Plain,
    Ruled,
    Tinted,
}

impl Default for ThemeStyle {
    fn default() -> Self {
        Self {
            paper: ThemePaper::A4,
            language: ThemeLanguage::English,
            font: ThemeFont::Times,
            heading_font: ThemeFont::Sans,
            body_size_pt: 11.0,
            line_height: 1.5,
            paragraph_spacing_pt: 6.0,
            margin_mm: 25.0,
            margins_mm: None,
            title_size_pt: 21.0,
            section_size_pt: 13.0,
            body_indent_em: 0.0,
            title_alignment: ThemeAlignment::Start,
            section_alignment: ThemeAlignment::Start,
            abstract_alignment: ThemeAlignment::Start,
            abstract_style: AbstractStyle::Plain,
            abstract_label: "Abstract".into(),
            section_rule: false,
            hyphenation: true,
            accent: "#29394c".into(),
        }
    }
}

impl CustomPaperTheme {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() as u64 > MAX_THEME_BYTES {
            return Err("主题文件不能超过 16 KiB".into());
        }
        let source = std::str::from_utf8(bytes).map_err(|_| "主题文件必须使用 UTF-8")?;
        let theme: Self = toml::from_str(source.trim_start_matches('\u{feff}'))
            .map_err(|error| format!("主题文件格式有误：{}", error.message()))?;
        theme.validate()?;
        Ok(theme)
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.version != 1 {
            return Err("仅支持第 1 版主题文件".into());
        }
        if self.id.is_empty()
            || self.id.len() > 48
            || !self
                .id
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            return Err("主题 id 须为 1–48 个小写字母、数字或连字符".into());
        }
        fn label(value: &str) -> bool {
            !value.trim().is_empty()
                && value.chars().count() <= 64
                && !value.chars().any(char::is_control)
        }
        if !label(&self.name) || !label(&self.style.abstract_label) {
            return Err("主题名称和摘要标题须为 1–64 个可见字符".into());
        }
        if !crate::theme::ThemeSettings::valid_color(&self.style.accent) {
            return Err("accent 须为 #RRGGBB 颜色".into());
        }
        let s = &self.style;
        if let Some(margins) = s.margins_mm {
            if margins.iter().any(|v| !(0.0..=50.0).contains(v)) {
                return Err("margins_mm 各边须为 0–50 mm".into());
            }
        }
        let limits = [
            ("body_size_pt", s.body_size_pt, 8.0..=18.0),
            ("line_height", s.line_height, 1.15..=2.5),
            ("paragraph_spacing_pt", s.paragraph_spacing_pt, 0.0..=20.0),
            ("margin_mm", s.margin_mm, 14.0..=32.0),
            ("title_size_pt", s.title_size_pt, 14.0..=32.0),
            ("section_size_pt", s.section_size_pt, 10.0..=20.0),
            ("body_indent_em", s.body_indent_em, 0.0..=3.0),
        ];
        for (key, value, range) in limits {
            if !range.contains(&value) {
                return Err(format!("{key} 超出范围 {range:?}"));
            }
        }
        Ok(())
    }

    pub fn apply(&self, layout: &mut LayoutDocument) -> Result<(), String> {
        self.validate()?;
        let mut next = layout.clone();
        let s = &self.style;
        PaperTheme::Original.apply(&mut next);
        next.paper.mode = match s.paper {
            ThemePaper::A4 => PaperMode::A4,
            ThemePaper::A5 => PaperMode::A5,
            ThemePaper::Letter => {
                next.paper.width_mm = 215.9;
                next.paper.height_mm = 279.4;
                PaperMode::Custom
            }
        };
        let [top_mm, right_mm, bottom_mm, left_mm] = s.margins_mm.unwrap_or([s.margin_mm; 4]);
        next.margins = PageMargins {
            top_mm,
            right_mm,
            bottom_mm,
            left_mm,
        };
        next.typography = TypographySettings {
            body_font: s.font.family().into(),
            body_font_size_pt: s.body_size_pt,
            line_height: s.line_height,
            paragraph_spacing_pt: s.paragraph_spacing_pt,
        };
        next.custom_paper_theme = Some(self.clone());
        let requested = next.margins.clone();
        next.validate_and_normalize()?;
        if next.margins != requested {
            return Err("页边距过大，请为正文保留足够空间".into());
        }
        *layout = next;
        Ok(())
    }

    fn language(&self) -> &'static str {
        match self.style.language {
            ThemeLanguage::English => "en",
            ThemeLanguage::Chinese => "zh-CN",
        }
    }

    fn css(&self) -> String {
        let s = &self.style;
        let (rule, background) = match s.abstract_style {
            AbstractStyle::Plain => ("0", "transparent"),
            AbstractStyle::Ruled => ("1px solid var(--paper-accent)", "transparent"),
            AbstractStyle::Tinted => ("0", "#f3f5f8"),
        };
        let accent = if crate::theme::ThemeSettings::valid_color(&s.accent) {
            &s.accent
        } else {
            "#29394c"
        };
        let abstract_label = super::render::escape_css_string(&s.abstract_label);
        let heading_font = font_stack(s.heading_font.family());
        let section_rule = if s.section_rule {
            "1px solid var(--paper-accent)"
        } else {
            "0"
        };
        let hyphens = if s.hyphenation { "auto" } else { "manual" };
        format!(
            "--paper-accent:{accent};--paper-heading-font:{heading_font};--paper-title-size:{}pt;--paper-section-size:{}pt;--paper-indent:{}em;--paper-title-align:{};--paper-section-align:{};--paper-abstract-align:{};--paper-abstract-border:{rule};--paper-abstract-background:{background};--paper-abstract-label:\"{abstract_label}\";--paper-section-rule:{section_rule};--paper-hyphens:{hyphens};",
            s.title_size_pt, s.section_size_pt, s.body_indent_em, s.title_alignment.css(),
            s.section_alignment.css(), s.abstract_alignment.css()
        )
    }

    pub fn specification(&self) -> String {
        let paper = match self.style.paper {
            ThemePaper::A4 => "A4",
            ThemePaper::A5 => "A5",
            ThemePaper::Letter => "Letter",
        };
        format!(
            "{paper} / {} pt / {} 倍",
            self.style.body_size_pt, self.style.line_height
        )
    }
}

fn font_stack(primary: &str) -> String {
    let fallback = match primary {
        "Noto Serif CJK SC" => {
            return r#""Times New Roman","Liberation Serif","Noto Serif CJK SC",serif"#.into()
        }
        "Times New Roman" => r#""Liberation Serif","Noto Serif CJK SC",serif"#,
        "Georgia" => r#""Times New Roman","Liberation Serif","Noto Serif CJK SC",serif"#,
        "Carlito" | "Noto Sans CJK SC" => r#""Noto Sans CJK SC",sans-serif"#,
        _ => r#""Noto Serif CJK SC",serif"#,
    };
    format!(
        r#""{}",{fallback}"#,
        super::render::escape_css_string(primary)
    )
}

impl LayoutDocument {
    pub fn paper_theme_class(&self) -> String {
        if self.custom_paper_theme.is_some() {
            "paper-theme paper-theme-custom".into()
        } else {
            self.paper_theme.class()
        }
    }

    pub fn paper_language(&self) -> &'static str {
        if let Some(theme) = &self.custom_paper_theme {
            return theme.language();
        }
        match self.paper_theme {
            PaperTheme::PhysicalReview | PaperTheme::NatureArticle | PaperTheme::PlosManuscript => {
                "en"
            }
            _ => "zh-CN",
        }
    }

    pub fn paper_typography_css(&self) -> String {
        let t = &self.typography;
        let font = if self.paper_theme == PaperTheme::Original && self.custom_paper_theme.is_none()
        {
            format!(r#""{}""#, super::render::escape_css_string(&t.body_font))
        } else {
            font_stack(&t.body_font)
        };
        let mut css = format!("--document-font-family:{font};--document-font-size:{}pt;--document-line-height:{};--document-paragraph-spacing:{}pt;",
            t.body_font_size_pt, t.line_height, t.paragraph_spacing_pt);
        if let Some(theme) = &self.custom_paper_theme {
            css.push_str(&theme.css());
        }
        css
    }
}
