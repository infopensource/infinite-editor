use crate::document::{LayoutDocument, ResourceBundle};
use crate::engine::{math_parse_options, ParserGateway};
use dioxus::document;
use markdown::mdast::Node;
use std::collections::HashSet;

const PAGE_BREAK_MARKER: &str = "<!-- infinite-editor:page-break -->";

pub fn run_markdown_command(command: String) {
    let command = serde_json::to_string(&command).unwrap_or_else(|_| "\"\"".into());
    let script = format!("window.InfiniteMarkdownEditor?.command({command});");
    let _ = document::eval(&script);
}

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

pub(crate) fn render_html_with_page_breaks(source: &str) -> Result<String, String> {
    let parser = ParserGateway::markdown_rs();
    let definitions = definition_sources(source)?;
    let mut output = String::new();
    let mut section_start = 0usize;

    for (index, section) in source.split(PAGE_BREAK_MARKER).enumerate() {
        if index > 0 {
            output.push_str(r#"<div class="infinite-page-break" aria-hidden="true"></div>"#);
            section_start += PAGE_BREAK_MARKER.len();
        }
        if section.trim().is_empty() {
            output.push_str("<p><br></p>");
        } else {
            let parse_source = format!("{section}\n\n{}", definitions.note_source);
            let tree = markdown::to_mdast(&parse_source, &math_parse_options())
                .map_err(|error| error.to_string())?;
            let Node::Root(root) = tree else {
                return Err("Markdown 根节点无效".to_string());
            };
            for child in root.children {
                let Some(position) = child.position() else {
                    continue;
                };
                if position.start.offset >= section.len() {
                    continue;
                }
                let html = if let Node::FootnoteDefinition(note) = &child {
                    let mut content = String::new();
                    for child in &note.children {
                        content.push_str(&render_note_aware_block(
                            &parser,
                            section,
                            child,
                            &definitions,
                            true,
                        )?);
                    }
                    let id = escape_html(&note.identifier);
                    format!(
                        "<section data-footnote-definition=\"{id}\" class=\"footnote-definition\"><span class=\"footnote-label\">[{id}]</span><div data-footnote-content=\"true\" class=\"footnote-content\">{content}</div></section>"
                    )
                } else {
                    render_note_aware_block(
                        &parser,
                        section,
                        &child,
                        &definitions,
                        false,
                    )?
                };
                let from = byte_offset_to_utf16(source, section_start + position.start.offset);
                let to = byte_offset_to_utf16(
                    source,
                    section_start + position.end.offset.min(section.len()),
                );
                output.push_str(&annotate_source_position(&html, from, to));
            }
        }
        section_start += section.len();
    }

    if source.ends_with("\n\n")
        && source
            .rsplit(PAGE_BREAK_MARKER)
            .next()
            .is_some_and(|section| !section.trim().is_empty())
    {
        output.push_str("<p><br></p>");
    }

    Ok(output)
}

fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

// Replace only parsed references, so examples in code and escaped Markdown
// remain literal. The ordinary compiler still owns escaping and formatting.
fn render_note_aware_block(
    parser: &ParserGateway,
    source: &str,
    node: &Node,
    definitions: &DefinitionSources,
    in_note: bool,
) -> Result<String, String> {
    let Some(position) = node.position() else {
        return Ok(String::new());
    };
    let end = position.end.offset.min(source.len());
    let mut block = String::with_capacity(end - position.start.offset);
    let mut prefix = "INFINITENOTEREFERENCE".to_string();
    fn references<'a>(node: &'a Node, output: &mut Vec<&'a markdown::mdast::FootnoteReference>) {
        if let Node::FootnoteReference(reference) = node {
            output.push(reference);
        }
        if let Some(children) = node.children() {
            for child in children {
                references(child, output);
            }
        }
    }
    let mut refs = Vec::new();
    references(node, &mut refs);
    if !refs.is_empty() {
        while source.contains(&prefix) {
            prefix.push('X');
        }
    }
    use std::fmt::Write as _;
    let mut cursor = position.start.offset;
    for (index, reference) in refs.iter().enumerate() {
        let Some(range) = &reference.position else {
            continue;
        };
        if range.start.offset < cursor || range.end.offset > end {
            continue;
        }
        // Keep the original punctuation boundaries around each reference.
        block.push_str(&source[cursor..range.start.offset]);
        write!(block, "[^{prefix}{index}TOKEN]").unwrap();
        cursor = range.end.offset;
    }
    block.push_str(&source[cursor..end]);
    if in_note {
        block = block
            .split('\n')
            .enumerate()
            .map(|(index, line)| {
                if index == 0 {
                    line
                } else {
                    line.strip_prefix("    ")
                        .or_else(|| line.strip_prefix('\t'))
                        .unwrap_or(line)
                }
            })
            .collect::<Vec<_>>()
            .join("\n");
    }
    if !definitions.link_source.is_empty() && !matches!(node, Node::Definition(_)) {
        block.push_str("\n\n");
        block.push_str(&definitions.link_source);
    }
    let html = parser
        .render_html_with_table_notes(&block, Some(&definitions.note_identifiers))
        .map_err(|error| error.message)?;
    if refs.is_empty() {
        return Ok(html);
    }
    let marker = format!("[^{prefix}");
    let mut rest = html.as_str();
    let mut output = String::with_capacity(html.len());
    while let Some((before, token)) = rest.split_once(&marker) {
        output.push_str(before);
        let digits = token.bytes().take_while(u8::is_ascii_digit).count();
        let reference = token[..digits].parse::<usize>().ok().and_then(|index| refs.get(index));
        if let (Some(reference), Some(tail)) = (reference, token[digits..].strip_prefix("TOKEN]")) {
            let id = escape_html(&reference.identifier);
            write!(output, "<sup data-footnote-reference=\"{id}\" class=\"footnote-reference\">[{id}]</sup>").unwrap();
            rest = tail;
        } else {
            output.push_str(&marker);
            rest = token;
        }
    }
    output.push_str(rest);
    Ok(output)
}

struct DefinitionSources {
    link_source: String,
    note_source: String,
    note_identifiers: HashSet<String>,
}

fn definition_sources(source: &str) -> Result<DefinitionSources, String> {
    let tree =
        markdown::to_mdast(source, &math_parse_options()).map_err(|error| error.to_string())?;
    let Node::Root(root) = tree else {
        return Err("Markdown 根节点无效".to_string());
    };

    let mut links = Vec::new();
    let mut notes = Vec::new();
    let mut note_identifiers = HashSet::new();
    for node in &root.children {
        let Some(position) = node.position() else {
            continue;
        };
        let block = &source[position.start.offset..position.end.offset];
        match node {
            Node::Definition(_) => links.push(block),
            Node::FootnoteDefinition(note) => {
                notes.push(block);
                note_identifiers.insert(note.identifier.clone());
            }
            _ => {}
        }
    }
    Ok(DefinitionSources {
        link_source: links.join("\n"),
        note_source: notes.join("\n\n"),
        note_identifiers,
    })
}

fn byte_offset_to_utf16(source: &str, offset: usize) -> usize {
    source[..offset].encode_utf16().count()
}

fn annotate_source_position(html: &str, from: usize, to: usize) -> String {
    let Some(opening) = html.find('<') else {
        return html.to_string();
    };
    let Some(tag_end) = html[opening..]
        .find(|character: char| character == '>' || character.is_whitespace())
        .map(|offset| opening + offset)
    else {
        return html.to_string();
    };
    let mut annotated = String::with_capacity(html.len() + 64);
    annotated.push_str(&html[..tag_end]);
    annotated.push_str(&format!(
        r#" data-markdown-from="{from}" data-markdown-to="{to}""#
    ));
    annotated.push_str(&html[tag_end..]);
    annotated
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
    fn notes_keep_their_source_order_and_cross_page_references() {
        let html = render_html_with_page_breaks(
            "引用[^f1]与普通注释[^plain]。\n\n[^plain]: 原位尾注。\n\n<!-- infinite-editor:page-break -->\n\n后续正文。\n\n[^f1]: 脚注 **加粗**。\n\n    第二段。",
        ).unwrap();
        assert!(html.contains("data-footnote-reference=\"f1\""), "{html}");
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
        assert!(html.contains(r#"Imported<sup data-footnote-reference="1" class="footnote-reference">[1]</sup>"#), "{html}");
        assert!(html.contains(r#"<sup data-footnote-reference="e2" class="footnote-reference">[e2]</sup>"#), "{html}");
        assert!(html.contains(r#"<code>[^1]</code> [^unknown] \[^1]"#), "{html}");
        assert_eq!(html.matches("data-footnote-definition").count(), 2, "{html}");
    }

    #[test]
    fn pipe_table_layout_and_note_references_render_together() {
        let source = "| 第一行<!-- infinite-editor:table=0;outer;1;40,60 --> | 内容 |\n| :--- | ---: |\n| 正文[^1] \\[^1]<!-- infinite-editor:align=center --><!-- infinite-editor:cell=1;1;0;middle;#eeddff --><!-- infinite-editor:row-page-break=1 --> | a\\|\\|b |\n\n[^1]: 尾注。";
        let html = render_html_with_page_breaks(source).unwrap();
        assert_eq!(html.matches("<tbody>").count(), 1, "{html}");
        assert!(!html.contains("<th"), "{html}");
        assert_eq!(html.matches("data-footnote-reference=\"1\"").count(), 1, "{html}");
        assert!(html.contains(r#"class="infinite-editor-table infinite-table-borders-outer""#), "{html}");
        assert!(html.contains(r#"<tr data-table-page-break-before="true">"#), "{html}");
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
        assert_eq!(html.matches("data-footnote-definition").count(), 2, "{html}");
        assert!(html.contains(r#"<td><section data-footnote-definition="1""#), "{html}");
        assert!(html.contains("<p>Second <em>reference</em>.</p>"), "{html}");
        assert!(!html.contains("[^1]"), "{html}");
    }

    #[test]
    fn explicit_html_table_notes_leave_literal_text_unchanged() {
        let source = r#"<table data-table-note-syntax="explicit"><tr><td><p>Literal [^1]</p><p>Note <sup data-footnote-reference="1">[1]</sup></p></td></tr></table>

[^1]: Endnote."#;
        let html = render_html_with_page_breaks(source).unwrap();
        assert_eq!(html.matches(r#"data-footnote-reference="1""#).count(), 1, "{html}");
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
