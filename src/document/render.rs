//! Shared document HTML and font CSS for preview and export.
use crate::document::{LayoutDocument, ResourceBundle};

pub(crate) use crate::engine::document_html::render_html_with_page_breaks;
#[cfg(test)]
use crate::engine::document_html::PAGE_BREAK_MARKER;

pub(crate) fn escape_css_string(value: &str) -> String {
    value
        .chars()
        .filter(|character| !character.is_control())
        .flat_map(|character| match character {
            '\\' => "\\\\".chars().collect::<Vec<_>>(),
            '"' => "\\\"".chars().collect::<Vec<_>>(),
            other => vec![other],
        })
        .collect()
}

pub(crate) fn embedded_font_css(layout: &LayoutDocument, resources: &ResourceBundle) -> String {
    let mut css = String::new();
    for font in &layout.resources.fonts {
        if font.family.trim().is_empty() || font.path.trim().is_empty() {
            continue;
        }
        let resource_path = if layout.resources.root.is_empty() {
            font.path.clone()
        } else {
            format!(
                "{}/{}",
                layout.resources.root.trim_end_matches('/'),
                font.path.trim_start_matches("./")
            )
        };
        let Some(data_url) = resources.get(&resource_path) else {
            continue;
        };
        let style = match font.style.as_str() {
            "italic" => "italic",
            "oblique" => "oblique",
            _ => "normal",
        };
        css.push_str(&format!(
            "@font-face{{font-family:\"{}\";src:url(\"{}\");font-weight:{};font-style:{};font-display:block;}}",
            escape_css_string(&font.family),
            data_url,
            font.weight.clamp(1, 1000),
            style,
        ));
    }
    css
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escaped_footnote_retains_prefix_inside_an_abstract_and_legacy_table() {
        let source = r#"<abstract>

Summary[^\f1].

</abstract>

<table><tr><td>Table[^\f1].</td></tr></table>

[^\f1]: Keep the prefix."#;
        let html = render_html_with_page_breaks(source).unwrap();
        assert_eq!(
            html.matches(r#"data-footnote-reference="\f1" class="footnote-reference">[f1]"#)
                .count(),
            2,
            "{html}"
        );
        assert!(html.contains(r#"data-footnote-definition="\f1""#), "{html}");
        assert!(html.contains(r#"class="footnote-label">[f1]"#), "{html}");
    }

    #[test]
    fn notes_keep_their_source_order_and_cross_page_references() {
        let html = render_html_with_page_breaks(
            "引用[^f1]与普通注释[^plain]。\n\n[^plain]: 原位尾注。\n\n<!-- infinite-editor:page-break -->\n\n后续正文。\n\n[^f1]: 脚注 **加粗**。\n\n    第二段。",
        ).unwrap();
        assert!(
            html.contains(r#"data-footnote-reference="f1" class="footnote-reference">[1]"#),
            "{html}"
        );
        assert!(html.contains(r#"class="footnote-label">[1]"#), "{html}");
        assert!(html.contains("data-footnote-reference=\"plain\""), "{html}");
        assert!(
            html.find("data-footnote-definition=\"plain\"").unwrap()
                < html.find("后续正文").unwrap(),
            "{html}"
        );
        assert!(html.contains("脚注 <strong>加粗</strong>。"), "{html}");
        assert!(html.contains("<p>第二段。</p>"), "{html}");
        assert_eq!(
            html.matches("data-footnote-definition=\"f1\"").count(),
            1,
            "{html}"
        );
    }

    #[test]
    fn note_rendering_escapes_html_and_leaves_code_examples_literal() {
        let html = render_html_with_page_breaks(
            "引用[^f1]，代码 `[^f1]`。\n\n[^f1]: <script>alert(1)</script>",
        )
        .unwrap();
        assert!(html.contains("<code>[^f1]</code>"), "{html}");
        assert_eq!(html.matches("data-footnote-reference").count(), 1, "{html}");
        assert!(!html.contains("<script>"), "{html}");
        assert!(html.contains("&lt;script&gt;"), "{html}");
    }

    #[test]
    fn renders_legacy_and_structured_table_notes_with_definitions_across_pages() {
        let source = format!(
            r#"<table><tbody><tr><td><ol><li>Imported[^1] and <sup data-footnote-reference="e2">[e2]</sup>. <code>[^1]</code> [^unknown] \[^1]</li></ol></td></tr></tbody></table>

{PAGE_BREAK_MARKER}

[^1]: Imported endnote.

[^e2]: Wrapped endnote."#
        );
        let html = render_html_with_page_breaks(&source).unwrap();
        assert_eq!(html.matches("data-footnote-reference").count(), 2, "{html}");
        assert!(
            html.contains(
                r#"Imported<sup data-footnote-reference="1" class="footnote-reference">[1]</sup>"#
            ),
            "{html}"
        );
        assert!(
            html.contains(
                r#"<sup data-footnote-reference="e2" class="footnote-reference">[e2]</sup>"#
            ),
            "{html}"
        );
        assert!(
            html.contains(r#"<code>[^1]</code> [^unknown] \[^1]"#),
            "{html}"
        );
        assert_eq!(
            html.matches("data-footnote-definition").count(),
            2,
            "{html}"
        );
    }

    #[test]
    fn pipe_table_layout_and_note_references_render_together() {
        let source = "| 第一行<!-- infinite-editor:table=0;outer;1;40,60 --> | 内容 |\n| :--- | ---: |\n| 正文[^1] \\[^1]<!-- infinite-editor:align=center --><!-- infinite-editor:cell=1;1;0;middle;#eeddff --><!-- infinite-editor:row-page-break=1 --> | a\\|\\|b |\n\n[^1]: 尾注。";
        let html = render_html_with_page_breaks(source).unwrap();
        assert_eq!(html.matches("<tbody>").count(), 1, "{html}");
        assert!(!html.contains("<th"), "{html}");
        assert_eq!(
            html.matches("data-footnote-reference=\"1\"").count(),
            1,
            "{html}"
        );
        assert!(
            html.contains(r#"class="infinite-editor-table infinite-table-borders-outer""#),
            "{html}"
        );
        assert!(
            html.contains(r#"<tr data-table-page-break-before="true">"#),
            "{html}"
        );
        assert!(html.contains(r#"style="text-align:center;text-align-last:auto;vertical-align:middle;background-color:#eeddff;""#), "{html}");
        assert!(html.contains("width:40%"), "{html}");
        assert!(html.contains("</sup> [^1]"), "{html}");
        assert!(html.contains("a||b"), "{html}");
        assert!(!html.contains("infinite-editor:"), "{html}");
    }

    #[test]
    fn legacy_table_keeps_reference_list_definitions_in_their_cell() {
        let source = r#"<table class="infinite-editor-table infinite-table-borders-all" data-table-header="false">
<tbody>
<tr><td><ol><li><p>Argument.[^1] Another.[^2]</p></li></ol></td></tr>
<tr><td><p><strong>Reference List</strong></p></td></tr>
<tr><td><section data-footnote-definition="1"><span class="footnote-label">[1]</span><div data-footnote-content="true"><p>First reference.</p></div></section><section data-footnote-definition="2"><span class="footnote-label">[2]</span><div data-footnote-content="true"><p>Second <em>reference</em>.</p></div></section></td></tr>
</tbody>
</table>"#;
        let html = render_html_with_page_breaks(source).unwrap();
        assert_eq!(html.matches("data-footnote-reference").count(), 2, "{html}");
        assert_eq!(
            html.matches("data-footnote-definition").count(),
            2,
            "{html}"
        );
        assert!(
            html.contains(r#"<td><section data-footnote-definition="1""#),
            "{html}"
        );
        assert!(html.contains("<p>Second <em>reference</em>.</p>"), "{html}");
        assert!(!html.contains("[^1]"), "{html}");
    }

    #[test]
    fn explicit_html_table_notes_leave_literal_text_unchanged() {
        let source = r#"<table data-table-note-syntax="explicit"><tr><td><p>Literal [^1]</p><p>Note <sup data-footnote-reference="1">[1]</sup></p></td></tr></table>

[^1]: Endnote."#;
        let html = render_html_with_page_breaks(source).unwrap();
        assert_eq!(
            html.matches(r#"data-footnote-reference="1""#).count(),
            1,
            "{html}"
        );
        assert!(html.contains("<p>Literal [^1]</p>"), "{html}");
    }

    #[test]
    fn explicit_page_break_is_inserted_between_rendered_sections() {
        let html =
            render_html_with_page_breaks(&format!("第一页\n\n{PAGE_BREAK_MARKER}\n\n第二页"))
                .expect("应渲染分页 Markdown");

        assert!(html.contains(">第一页</p>"));
        assert!(html.contains(r#"data-markdown-from="0""#), "{html}");
        assert!(html.contains("infinite-page-break"));
        assert!(html.contains(">第二页</p>"));
    }

    #[test]
    fn raw_html_stays_escaped_around_generated_page_breaks() {
        let html = render_html_with_page_breaks(&format!(
            "<script>alert(1)</script>\n{PAGE_BREAK_MARKER}\n正文"
        ))
        .expect("应安全渲染");

        assert!(!html.contains("<script>"));
        assert!(html.contains("infinite-page-break"));
    }

    #[test]
    fn trailing_page_break_keeps_an_empty_page() {
        let html = render_html_with_page_breaks(&format!("正文\n\n{PAGE_BREAK_MARKER}"))
            .expect("应保留末尾分页");

        assert!(html.ends_with("<p><br></p>"));
    }

    #[test]
    fn markdown_renderer_preserves_composed_gfm_marks() {
        let html = render_html_with_page_breaks("~~**组合格式**~~").expect("应渲染组合格式");

        assert!(
            html.contains("<del><strong>组合格式</strong></del>"),
            "{html}"
        );
        assert!(html.contains(r#"data-markdown-from="0""#), "{html}");
    }

    #[test]
    fn reference_links_share_definitions_across_rendered_blocks() {
        let html = render_html_with_page_breaks(
            "[引用式链接][markdown-guide]\n\n后续段落\n\n[markdown-guide]: https://www.markdownguide.org/ \"Markdown Guide\"",
        )
        .expect("引用式链接应能访问文档级定义");

        assert!(
            html.contains(
                r#"<a href="https://www.markdownguide.org/" title="Markdown Guide">引用式链接</a>"#
            ),
            "{html}"
        );
        assert!(!html.contains("[markdown-guide]:"), "{html}");
    }

    #[test]
    fn empty_list_placeholder_survives_markdown_rendering() {
        let html =
            render_html_with_page_breaks("- 第一项\n- &nbsp;").expect("空列表项应可重新渲染");

        assert_eq!(html.matches("<li>").count(), 2, "{html}");
    }
}
