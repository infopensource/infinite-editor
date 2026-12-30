use std::collections::{BTreeMap, HashSet};
use std::fmt::Write;

use markdown::mdast::Node;

use super::table_format::{write_columns, write_dimension_style};
use super::{grid_table, ParserGateway};
use grid_table::{GridBlock, GridTable, ParsedMarkdown};

pub(crate) const PAGE_BREAK_MARKER: &str = "<!-- infinite-editor:page-break -->";

struct Definitions {
    links: String,
    notes: HashSet<String>,
}

pub(crate) fn render_html_with_page_breaks(source: &str) -> Result<String, String> {
    let document = parse(source, None)?;
    let definitions = definitions(source, &document);
    // Keep existing explicit breaks, including adjacent HTML blocks. A
    // marker inside a recognized grid belongs to its cell Markdown.
    let mut grid_ranges = document.grids.iter().peekable();
    let mut blocks = document.root.children().into_iter().flatten().peekable();
    let mut section_start = 0;
    let mut offset = 0;
    let mut utf16 = 0;
    let mut output = String::new();
    for (position, _) in source.match_indices(PAGE_BREAK_MARKER) {
        while grid_ranges
            .peek()
            .is_some_and(|(_, grid)| grid.end <= position)
        {
            grid_ranges.next();
        }
        if grid_ranges
            .peek()
            .is_some_and(|(start, grid)| **start <= position && position < grid.end)
        {
            continue;
        }
        while blocks
            .peek()
            .and_then(|node| node.position())
            .is_some_and(|range| range.end.offset <= position)
        {
            blocks.next();
        }
        if blocks.peek().is_some_and(|node| {
            matches!(node, Node::Html(html) if super::paper_block::parse(&html.value).is_some())
                && node
                    .position()
                    .is_some_and(|range| range.start.offset <= position)
        }) {
            continue;
        }
        render_section(
            &source[section_start..position],
            &definitions,
            &mut output,
            &mut offset,
            &mut utf16,
            section_start,
        )?;
        output.push_str(r#"<div class="infinite-page-break" aria-hidden="true"></div>"#);
        section_start = position + PAGE_BREAK_MARKER.len();
        utf16 += source[offset..section_start].encode_utf16().count();
        offset = section_start;
    }
    if section_start == 0 {
        render_document(
            source,
            &document,
            &definitions,
            &mut output,
            &mut offset,
            &mut utf16,
            0,
            true,
        )?;
    } else {
        render_section(
            &source[section_start..],
            &definitions,
            &mut output,
            &mut offset,
            &mut utf16,
            section_start,
        )?;
    }
    if source.ends_with("\n\n") && !source[section_start..].trim().is_empty() {
        output.push_str("<p><br></p>");
    }
    Ok(output)
}

#[cfg(test)]
pub(super) fn render_grid_markdown(source: &str) -> Result<Option<String>, String> {
    if !grid_table::might_contain_grid(source) && !super::paper_block::might_contain(source) {
        return Ok(None);
    }
    let document = parse(source, None)?;
    if document.grids.is_empty() && !document.root.children().is_some_and(|nodes| nodes.iter().any(|node| matches!(node, Node::Html(html) if super::paper_block::parse(&html.value).is_some()))) {
        return Ok(None);
    }
    let definitions = definitions(source, &document);
    let mut output = String::new();
    render_document(
        source,
        &document,
        &definitions,
        &mut output,
        &mut 0,
        &mut 0,
        0,
        false,
    )?;
    Ok(Some(output))
}

fn parse(source: &str, notes: Option<&HashSet<String>>) -> Result<ParsedMarkdown, String> {
    grid_table::parse(source, notes).map_err(|error| error.message)
}

fn render_section(
    source: &str,
    definitions: &Definitions,
    output: &mut String,
    offset: &mut usize,
    utf16: &mut usize,
    base: usize,
) -> Result<(), String> {
    let document = parse(source, Some(&definitions.notes))?;
    render_document(
        source,
        &document,
        definitions,
        output,
        offset,
        utf16,
        base,
        true,
    )
}

fn render_document(
    source: &str,
    document: &ParsedMarkdown,
    definitions: &Definitions,
    output: &mut String,
    offset: &mut usize,
    utf16: &mut usize,
    base: usize,
    annotate: bool,
) -> Result<(), String> {
    if source.trim().is_empty() {
        if annotate {
            output.push_str("<p><br></p>");
        }
        return Ok(());
    }
    let Some(children) = document.root.children() else {
        return Err("Markdown 根节点无效".to_string());
    };
    for node in children {
        let html = render_block(source, node, &document.grids, definitions, false)?;
        if annotate {
            let Some(position) = node.position() else {
                continue;
            };
            let start = position.start.offset.min(source.len());
            let end = position.end.offset.min(source.len()).max(start);
            let prev = (*offset).saturating_sub(base).min(source.len());
            let from = if start >= prev {
                *utf16 + source[prev..start].encode_utf16().count()
            } else {
                source[..start].encode_utf16().count()
            };
            let to = from + source[start..end].encode_utf16().count();
            *offset = end + base;
            *utf16 = to;
            annotate_source_position(output, &html, from, to);
        } else {
            output.push_str(&html);
        }
    }
    Ok(())
}

pub(super) fn escape_html(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

fn explicit_footnote_number(identifier: &str) -> Option<&str> {
    identifier
        .strip_prefix(['f', 'F'])
        .filter(|digits| !digits.is_empty() && digits.bytes().all(|byte| byte.is_ascii_digit()))
}

pub(super) fn escaped_footnote_identifier(identifier: &str) -> Option<&str> {
    identifier
        .strip_prefix('\\')
        .filter(|id| explicit_footnote_number(id).is_some())
}

pub(super) fn visible_note_identifier(identifier: &str) -> &str {
    escaped_footnote_identifier(identifier)
        .or_else(|| explicit_footnote_number(identifier))
        .unwrap_or(identifier)
}

fn render_note(
    source: &str,
    note: &markdown::mdast::FootnoteDefinition,
    grids: &BTreeMap<usize, GridBlock>,
    definitions: &Definitions,
) -> Result<String, String> {
    let id = escape_html(&note.identifier);
    let label = escape_html(visible_note_identifier(&note.identifier));
    let mut output = format!(
        r#"<section data-footnote-definition="{id}" class="footnote-definition"><span class="footnote-label">[{label}]</span><div data-footnote-content="true" class="footnote-content">"#
    );
    for child in &note.children {
        output.push_str(&render_block(source, child, grids, definitions, true)?);
    }
    output.push_str("</div></section>");
    Ok(output)
}

fn render_grid(table: &GridTable, definitions: &Definitions) -> Result<String, String> {
    let banded = if table.banded {
        " infinite-table-banded"
    } else {
        ""
    };
    let mut html = format!(
        r#"<table class="infinite-editor-table infinite-table-borders-{}{banded}" data-table-header="{}""#,
        table.borders, table.header
    );
    write_dimension_style(&mut html, &table.widths_mm, table.border_width_pt);
    html.push('>');
    write_columns(&mut html, &table.widths, &table.widths_mm);
    let header_rows = if table.header { table.header_rows } else { 0 };
    html.push_str(if header_rows > 0 {
        "<thead>"
    } else {
        "<tbody>"
    });
    for (r, row) in table.rows.iter().enumerate() {
        if r == header_rows && r != 0 {
            html.push_str("</thead><tbody>");
        }
        html.push_str("<tr");
        if row.page_break_before {
            html.push_str(r#" data-table-page-break-before="true""#);
        }
        if let Some(height) = row.height_mm {
            write!(html, r#" style="height:{height}mm""#).unwrap();
        }
        html.push('>');
        for cell in &row.cells {
            let tag = if cell.header { "th" } else { "td" };
            write!(html, "<{tag}").unwrap();
            if cell.rowspan > 1 {
                write!(html, r#" rowspan="{}""#, cell.rowspan).unwrap();
            }
            if cell.colspan > 1 {
                write!(html, r#" colspan="{}""#, cell.colspan).unwrap();
            }
            if cell.align.is_some() || cell.valign != "top" || cell.fill.is_some() {
                html.push_str(r#" style=""#);
                if let Some(align) = &cell.align {
                    write!(html, "text-align:{align};text-align-last:auto;").unwrap();
                }
                if cell.valign != "top" {
                    write!(html, "vertical-align:{};", cell.valign).unwrap();
                }
                if let Some(fill) = &cell.fill {
                    write!(html, "background-color:{fill};").unwrap();
                }
                html.push('"');
            }
            html.push('>');
            if !cell.source.is_empty() {
                let document = parse(&cell.source, Some(&definitions.notes))?;
                render_document(
                    &cell.source,
                    &document,
                    definitions,
                    &mut html,
                    &mut 0,
                    &mut 0,
                    0,
                    false,
                )?;
            }
            write!(html, "</{tag}>").unwrap();
        }
        html.push_str("</tr>");
    }
    html.push_str(if header_rows == table.rows.len() {
        "</thead></table>"
    } else {
        "</tbody></table>"
    });
    Ok(html)
}

enum Replacement<'a> {
    Grid(&'a GridTable),
    Note(&'a markdown::mdast::FootnoteDefinition),
    Reference(&'a str),
}

fn replacements<'a>(
    node: &'a Node,
    grids: &'a BTreeMap<usize, GridBlock>,
    output: &mut Vec<(usize, usize, Replacement<'a>)>,
) {
    if let Some(position) = node.position() {
        let start = position.start.offset;
        let end = position.end.offset;
        let replacement =
            if matches!(node, Node::Paragraph(_) | Node::Table(_)) && grids.contains_key(&start) {
                Some(Replacement::Grid(&grids[&start].table))
            } else {
                match node {
                    Node::FootnoteDefinition(note) => Some(Replacement::Note(note)),
                    Node::FootnoteReference(note) => Some(Replacement::Reference(&note.identifier)),
                    _ => None,
                }
            };
        if let Some(replacement) = replacement {
            output.push((start, end, replacement));
            return;
        }
    }
    if let Some(children) = node.children() {
        for child in children {
            replacements(child, grids, output);
        }
    }
}

fn render_block(
    source: &str,
    node: &Node,
    grids: &BTreeMap<usize, GridBlock>,
    definitions: &Definitions,
    in_note: bool,
) -> Result<String, String> {
    let Some(position) = node.position() else {
        return Ok(String::new());
    };
    let start = position.start.offset;
    let end = position.end.offset.min(source.len());
    if matches!(node, Node::Paragraph(_) | Node::Table(_)) {
        if let Some(grid) = grids.get(&start) {
            return render_grid(&grid.table, definitions);
        }
    }
    if let Node::Html(html) = node {
        if let Some(block) = super::paper_block::parse(&html.value) {
            if block.tag == "authors" {
                return Ok(match super::authors::parse(block.body) {
                    Some(authors) => super::authors::render(&authors),
                    None => format!("<pre>{}</pre>", escape_html(&html.value)),
                });
            }
            let parsed = parse(block.body, Some(&definitions.notes))?;
            let tag = block.tag;
            let mut output = format!(r#"<section class="paper-{tag}" data-paper-{tag}="true""#);
            if let Some(title) = block.title {
                let title = super::paper_block::decode_entities(title);
                let title = title.trim();
                if !title.is_empty() {
                    write!(output, r#" data-abstract-title="{}""#, escape_html(title)).unwrap();
                }
            }
            output.push('>');
            render_document(
                block.body,
                &parsed,
                definitions,
                &mut output,
                &mut 0,
                &mut 0,
                0,
                false,
            )?;
            output.push_str("</section>");
            return Ok(output);
        }
    }
    if let Node::FootnoteDefinition(note) = node {
        return render_note(source, note, grids, definitions);
    }
    let mut edits = Vec::new();
    replacements(node, grids, &mut edits);
    let mut prefix = "INFINITEMARKDOWNPLACEHOLDER".to_string();
    if !edits.is_empty() {
        while source.contains(&prefix) {
            prefix.push('X');
        }
    }
    let mut block = String::with_capacity(end - start);
    let mut cursor = start;
    let mut rendered = Vec::with_capacity(edits.len());
    for (index, (from, to, replacement)) in edits.into_iter().enumerate() {
        if from < cursor || to > end {
            continue;
        }
        block.push_str(&source[cursor..from]);
        let token = format!("{prefix}{index}TOKEN");
        let (marker, html, is_block) = match replacement {
            Replacement::Reference(identifier) => {
                write!(block, "[^{token}]").unwrap();
                let id = escape_html(identifier);
                let label = escape_html(visible_note_identifier(identifier));
                (
                    format!("[^{token}]"),
                    format!(
                        r#"<sup data-footnote-reference="{id}" class="footnote-reference">[{label}]</sup>"#
                    ),
                    false,
                )
            }
            Replacement::Grid(grid) => {
                write!(block, "<!--{token}-->").unwrap();
                (
                    format!("&lt;!--{token}--&gt;"),
                    render_grid(grid, definitions)?,
                    true,
                )
            }
            Replacement::Note(note) => {
                write!(block, "<!--{token}-->").unwrap();
                (
                    format!("&lt;!--{token}--&gt;"),
                    render_note(source, note, grids, definitions)?,
                    true,
                )
            }
        };
        rendered.push((marker, html, is_block));
        cursor = to;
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
    if !definitions.links.is_empty() && !matches!(node, Node::Definition(_)) {
        block.push_str("\n\n");
        block.push_str(&definitions.links);
    }
    let mut html = ParserGateway::markdown_rs()
        .render_html_with_table_notes(&block, Some(&definitions.notes))
        .map_err(|error| error.message)?;
    for (marker, value, is_block) in rendered {
        if is_block {
            let wrapped = format!("<p>{marker}</p>");
            if let Some(from) = html.find(&wrapped) {
                html.replace_range(from..from + wrapped.len(), &value);
                continue;
            }
        }
        if let Some(from) = html.find(&marker) {
            html.replace_range(from..from + marker.len(), &value);
        }
    }
    Ok(html)
}

fn definitions(source: &str, document: &ParsedMarkdown) -> Definitions {
    let mut links = String::new();
    if let Some(children) = document.root.children() {
        for node in children {
            if let Node::Definition(definition) = node {
                if let Some(position) = &definition.position {
                    links.push_str(&source[position.start.offset..position.end.offset]);
                    links.push('\n');
                }
            }
        }
    }
    Definitions {
        links,
        notes: document.notes.clone(),
    }
}

fn annotate_source_position(output: &mut String, html: &str, from: usize, to: usize) {
    let Some(opening) = html.find('<') else {
        output.push_str(html);
        return;
    };
    let Some(tag_end) = html[opening..]
        .find(|c: char| c == '>' || c.is_whitespace())
        .map(|offset| opening + offset)
    else {
        output.push_str(html);
        return;
    };
    output.push_str(&html[..tag_end]);
    write!(
        output,
        r#" data-markdown-from="{from}" data-markdown-to="{to}""#
    )
    .unwrap();
    output.push_str(&html[tag_end..]);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::{infinite_ast::InfiniteAstNode, InfiniteAstDocument};

    #[test]
    fn grid_formats_spans_pagination_and_notes_in_preview_and_rich_ast() {
        let source = include_str!("../../web/wysiwyg/fixtures/grid_table.md");
        let html = render_html_with_page_breaks(source).unwrap();
        assert!(
            html.contains(r#"<td colspan="2"><p><strong>Main body</strong>"#),
            "{html}"
        );
        assert!(html.contains(r#"<td rowspan="2">"#), "{html}");
        assert!(
            html.contains(r#"<tr data-table-page-break-before="true">"#),
            "{html}"
        );
        assert!(html.contains("width:72mm"), "{html}");
        assert!(
            html.contains("width:130mm;--infinite-table-border-width:0.75pt;"),
            "{html}"
        );
        assert!(html.contains("height:11mm"), "{html}");
        assert!(html.contains("text-align:justify;text-align-last:auto;vertical-align:middle;background-color:#eeddff;"), "{html}");
        assert!(
            html.contains("<ol>") && html.contains("<li>Compare the evidence.</li>"),
            "{html}"
        );
        assert_eq!(
            html.matches(r#"data-footnote-reference="inside""#).count(),
            2,
            "{html}"
        );
        assert!(
            html.contains(r#"data-footnote-reference="outside""#),
            "{html}"
        );
        assert!(
            html.contains(r#"<td><section data-footnote-definition="inside""#),
            "{html}"
        );
        assert!(html.contains("<p>A second paragraph.</p>"), "{html}");
        assert!(
            html.contains(r#"data-footnote-definition="quoted""#),
            "{html}"
        );
        assert!(!html.contains("infinite-editor:grid"), "{html}");

        let ast = InfiniteAstDocument::from_markdown_rs(source).unwrap();
        let InfiniteAstNode::Paragraph { children } = &ast.children[0] else {
            panic!("expected first paragraph");
        };
        assert!(
            matches!(&children[1], InfiniteAstNode::FootnoteReference { identifier } if identifier == "inside")
        );
        assert!(
            matches!(&ast.children[1], InfiniteAstNode::OpaqueBlock { syntax, .. } if syntax == "grid_table")
        );
    }

    #[test]
    fn grids_are_parsed_in_containers_but_not_in_code() {
        let grid = "+--------+\n| First  |\n|        |\n| Second |\n+--------+";
        let quote = grid
            .lines()
            .map(|line| format!("> {line}"))
            .collect::<Vec<_>>()
            .join("\n");
        let source = format!("{quote}\n\n```text\n{grid}\n```");
        let html = render_html_with_page_breaks(&source).unwrap();
        assert_eq!(html.matches("<table").count(), 1, "{html}");
        assert!(
            html.contains("<blockquote") && html.contains("<code"),
            "{html}"
        );
        assert_eq!(ParserGateway::markdown_rs().word_count(grid), 2);
    }

    #[test]
    fn block_placeholders_in_containers_do_not_wrap_tables_or_notes_in_paragraphs() {
        let source = "> +-------+\n> | Inner |\n> +-------+\n\n> [^q]: Quoted note body";
        let html = render_html_with_page_breaks(source).unwrap();
        assert!(html.contains("<table"), "{html}");
        assert!(html.contains(r#"data-footnote-definition="q""#), "{html}");
        assert!(!html.contains("<p><table"), "{html}");
        assert!(!html.contains("<p><section"), "{html}");
    }

    #[test]
    fn folded_grid_sentinels_and_escaped_joints_match_js_encoder() {
        // Exact wire format emitted by web/wysiwyg/tables/grid.js when fold:true.
        let source = concat!(
            "+----------------------------------+ <!-- infinite-editor:grid={\"fold\":true} -->\n",
            "| TrailArrow↪↪↵                    |\n",
            "| TrailEnd↵↵↵                      |\n",
            "| DoubleArrow↪↪↪↪↵                 |\n",
            "| ArrowEnd↪↪↵↵↵                    |\n",
            "| Part1↪                           |\n",
            "| Part2                            |\n",
            "| Escaped↪↪↪                       |\n",
            "| After                            |\n",
            "| ␛p ␛j ␛e [^gn]                   |\n",
            "|                                  |\n",
            "| [^gn]: Note inside grid          |\n",
            "+----------------------------------+\n",
            "\n",
            "Body [^gn].\n"
        );
        let html = render_html_with_page_breaks(source).unwrap();
        assert!(html.contains("TrailArrow↪"), "{html}");
        assert!(html.contains("TrailEnd↵"), "{html}");
        assert!(html.contains("DoubleArrow↪↪"), "{html}");
        assert!(html.contains("ArrowEnd↪↵"), "{html}");
        assert!(html.contains("Part1Part2"), "{html}");
        assert!(html.contains("Escaped↪After"), "{html}");
        assert!(html.contains("| + ␛"), "{html}");
        assert_eq!(
            html.matches(r#"data-footnote-reference="gn""#).count(),
            2,
            "{html}"
        );
        assert!(
            html.contains(r#"data-footnote-definition="gn""#),
            "{html}"
        );
        assert!(InfiniteAstDocument::from_markdown_rs(source).is_ok());
    }

    #[test]
    fn regression_fixture_parses_to_ast_and_html_without_error() {
        let source = include_str!("../../web/wysiwyg/fixtures/regression.md");
        let html = render_html_with_page_breaks(source).expect("regression fixture HTML");
        let ast = InfiniteAstDocument::from_markdown_rs(source).expect("regression fixture AST");
        assert!(!html.is_empty());
        assert!(!ast.children.is_empty());
    }
}
