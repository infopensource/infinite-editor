use markdown::mdast::Node;
use std::collections::HashSet;

use super::table_alignment::render_cell_alignment;
use super::table_format::render_table_format;
use super::word_count::WordCounter;
use super::InfiniteAstDocument;
#[cfg(test)]
use super::document_html;
use super::{grid_table, html_table};

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum EditorMode {
    MarkdownSource,
    Wysiwyg,
}

impl EditorMode {
    pub fn label(self) -> &'static str {
        match self {
            EditorMode::MarkdownSource => "Markdown 源码",
            EditorMode::Wysiwyg => "所见即所得",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParseError {
    pub message: String,
}

#[derive(Clone, Copy, Default)]
pub struct ParserGateway;

impl ParserGateway {
    pub fn markdown_rs() -> Self {
        Self
    }

    #[cfg(test)]
    pub fn render_html(&self, source: &str) -> Result<String, ParseError> {
        if let Some(html) =
            document_html::render_grid_markdown(source).map_err(|message| ParseError { message })?
        {
            return Ok(html);
        }
        self.render_html_with_table_notes(source, None)
    }

    pub(crate) fn render_html_with_table_notes(
        &self,
        source: &str,
        identifiers: Option<&HashSet<String>>,
    ) -> Result<String, ParseError> {
        let tables = html_table::prepare(source, identifiers);
        let markdown = tables.as_ref().map_or(source, |(markdown, _)| markdown);
        markdown::to_html_with_options(markdown, &math_options())
            .map(|html| {
                let mut html = render_cell_alignment(&render_table_format(
                    &render_paragraph_metadata(&render_explicit_line_breaks(&html)),
                ));
                if let Some((_, replacements)) = tables {
                    for (marker, table) in replacements {
                        html = html.replace(&marker, &table);
                    }
                }
                html
            })
            .map_err(|error| ParseError {
                message: error.to_string(),
            })
    }

    pub fn parse_infinite_ast(&self, source: &str) -> Result<InfiniteAstDocument, ParseError> {
        InfiniteAstDocument::from_markdown_rs(source)
    }

    /// Counts visible text with Word-style multilingual rules, excluding Markdown syntax.
    pub fn word_count(&self, source: &str) -> usize {
        let mut counter = WordCounter::default();
        match grid_table::parse(source, None) {
            Ok(document) => count_visible_words(
                &document.root,
                &mut counter,
                &document.grids,
                &document.notes,
            ),
            Err(_) => counter.push_str(source),
        }
        counter.finish()
    }

    /// Selected rich text is already visible text; never reinterpret it as Markdown.
    pub fn plain_text_word_count(&self, text: &str) -> usize {
        let mut counter = WordCounter::default();
        counter.push_str(text);
        counter.finish()
    }
}

// Find the closing `>` of an HTML tag starting at `rest[0] == '<'`, ignoring `>` inside quotes.
fn find_tag_end(rest: &str) -> Option<usize> {
    let bytes = rest.as_bytes();
    if bytes.first() != Some(&b'<') {
        return None;
    }
    let mut quote: Option<u8> = None;
    for (index, &byte) in bytes.iter().enumerate().skip(1) {
        match quote {
            Some(q) if byte == q => quote = None,
            Some(_) => {}
            None if byte == b'"' || byte == b'\'' => quote = Some(byte),
            None if byte == b'>' => return Some(index),
            None => {}
        }
    }
    None
}

fn tag_name_matches(inner: &str, tag: &str) -> bool {
    inner.strip_prefix(tag).is_some_and(|after| {
        after.is_empty() || after.starts_with(|c: char| c.is_ascii_whitespace() || c == '/')
    })
}

fn find_enclosing_opening_tag(haystack: &str, tag: &str) -> Option<(usize, usize)> {
    let mut cursor = haystack.len();
    let mut depth = 0usize;
    while let Some(lt) = haystack[..cursor].rfind('<') {
        if let Some(gt_rel) = find_tag_end(&haystack[lt..]) {
            let tag_end = lt + gt_rel + 1;
            let inner = &haystack[lt + 1..lt + gt_rel];
            if let Some(closing) = inner.strip_prefix('/') {
                if closing.trim() == tag {
                    depth += 1;
                }
            } else if tag_name_matches(inner, tag) && !inner.trim_end().ends_with('/') {
                if depth == 0 {
                    return Some((lt, tag_end));
                }
                depth -= 1;
            }
        }
        cursor = lt;
    }
    None
}

fn inject_inline_style(output: &mut String, tag_start: usize, tag_end: usize, style: &str) -> usize {
    if style.is_empty() {
        return 0;
    }
    let opening = &output[tag_start..tag_end];
    let mut attr_search = 0;
    while let Some(rel) = opening[attr_search..].find("style=\"") {
        let pos = attr_search + rel;
        let preceded_by_ws = pos > 0 && opening.as_bytes()[pos - 1].is_ascii_whitespace();
        let value_start = pos + "style=\"".len();
        if preceded_by_ws {
            if let Some(close_rel) = opening[value_start..].find('"') {
                let value_end = tag_start + value_start + close_rel;
                let existing = &output[tag_start + value_start..value_end];
                let insertion = if !existing.is_empty() && !existing.ends_with(';') {
                    format!(";{style}")
                } else {
                    style.to_string()
                };
                let delta = insertion.len();
                output.insert_str(value_end, &insertion);
                return delta;
            }
        }
        attr_search = value_start;
    }
    let insertion = format!(" style=\"{style}\"");
    let delta = insertion.len();
    output.insert_str(tag_end - 1, &insertion);
    delta
}

// Only recognize our exact trailing paragraph metadata. Arbitrary HTML remains escaped.
fn render_paragraph_metadata(html: &str) -> String {
    let mut output = html.to_string();
    let prefix = "&lt;!-- infinite-editor:";
    let suffix = " --&gt;";
    let mut search_from = 0;
    while let Some(relative) = output[search_from..].find(prefix) {
        let start = search_from + relative;
        let mut end = start;
        let mut style = String::new();
        let mut item_style = String::new();
        let mut continuation = false;
        while output[end..].starts_with(prefix) {
            let value_start = end + prefix.len();
            let Some(length) = output[value_start..].find(suffix) else {
                break;
            };
            let marker = &output[value_start..value_start + length];
            if let Some(align) = marker
                .strip_prefix("align=")
                .filter(|align| ["left", "center", "right", "justify"].contains(align))
            {
                style.push_str(&format!("text-align:{align};text-align-last:auto;"));
            } else if marker == "continuation=1" {
                continuation = true;
            } else if let Some((key, level)) = marker.split_once('=') {
                let level = level
                    .chars()
                    .next()
                    .filter(|digit| matches!(digit, '1'..='9'))
                    .filter(|_| level.bytes().all(|digit| digit.is_ascii_digit()))
                    .and_then(|_| level.parse::<usize>().ok())
                    .and_then(|level| level.checked_mul(2));
                match (key, level) {
                    ("indent", Some(level)) => {
                        style.push_str(&format!("margin-inline-start:{level}em;"))
                    }
                    ("list-indent", Some(level)) => {
                        item_style.push_str(&format!("margin-inline-start:{level}em;"))
                    }
                    _ => break,
                }
            } else {
                break;
            }
            end = value_start + length + suffix.len();
        }
        let tag = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "li"]
            .into_iter()
            .find(|tag| output[end..].starts_with(&format!("</{tag}>")))
            .or_else(|| {
                // Tight lists omit <p>. Their first paragraph can be followed
                // by a sublist rather than the list item's closing tag.
                ["\n<ul>", "\n<ol>", "\n<ol start="]
                    .into_iter()
                    .any(|prefix| output[end..].starts_with(prefix))
                    .then_some("li")
            });
        if end > start {
            if let Some(tag) = tag {
                if let Some((open_start, open_end)) =
                    find_enclosing_opening_tag(&output[..start], tag)
                {
                    // Continuations preserve the ancestry and numbering of a
                    // split list without displaying a second empty heading.
                    continuation &= matches!(tag, "p" | "li")
                        && ["\u{a0}", "&nbsp;"].contains(&&output[open_end..start]);
                    if continuation {
                        item_style.push_str("list-style:none;");
                        if tag == "p" {
                            style.push_str("display:none;");
                        }
                    }
                    output.replace_range(start..end, "");
                    if continuation && tag == "li" {
                        output.replace_range(open_end..start, "");
                    }
                    if tag == "li" {
                        style.push_str(&item_style);
                    }
                    inject_inline_style(&mut output, open_start, open_end, &style);
                    let mut li_delta = 0;
                    if tag != "li" && !item_style.is_empty() {
                        if let Some((li_start, li_end)) =
                            find_enclosing_opening_tag(&output[..open_start], "li")
                        {
                            li_delta = inject_inline_style(&mut output, li_start, li_end, &item_style);
                        }
                    }
                    search_from = open_start + li_delta;
                    continue;
                }
            }
        }
        search_from = start + prefix.len();
    }
    output
}

fn render_explicit_line_breaks(html: &str) -> String {
    let mut output = String::with_capacity(html.len());
    let mut rest = html;
    let mut code_depth = 0usize;
    let mut font_depth = 0usize;
    while let Some(lt) = rest.find('<') {
        let (text, tag_and_rest) = rest.split_at(lt);
        if code_depth == 0 {
            output.push_str(&render_font_spans(&replace_escaped_br(text), &mut font_depth));
        } else {
            output.push_str(text);
        }
        let Some(gt_rel) = find_tag_end(tag_and_rest) else {
            output.push_str(tag_and_rest);
            rest = "";
            break;
        };
        let tag_end = gt_rel + 1;
        let tag = &tag_and_rest[..tag_end];
        output.push_str(tag);
        let inner = &tag[1..gt_rel];
        if let Some(closing) = inner.strip_prefix('/') {
            if closing.trim() == "code" {
                code_depth = code_depth.saturating_sub(1);
            }
        } else if tag_name_matches(inner, "code") && !inner.trim_end().ends_with('/') {
            code_depth += 1;
        }
        rest = &tag_and_rest[tag_end..];
    }
    if !rest.is_empty() {
        if code_depth == 0 {
            output.push_str(&render_font_spans(&replace_escaped_br(rest), &mut font_depth));
        } else {
            output.push_str(rest);
        }
    }
    // markdown-rs formats a hard break as `<br>\n`. With `white-space:
    // break-spaces`, that source-formatting newline would paint a second blank
    // line after the actual BR. Soft line breaks remain untouched.
    output
        .replace("<br>\r\n", "<br>")
        .replace("<br>\n", "<br>")
        .replace("<br />\r\n", "<br>")
        .replace("<br />\n", "<br>")
}

fn replace_escaped_br(value: &str) -> String {
    value
        .replace("&lt;br/&gt;", "<br>")
        .replace("&lt;br /&gt;", "<br>")
        .replace("&lt;br&gt;", "<br>")
}

// Accept only the font spans emitted by the editor. All other raw HTML stays escaped.
fn render_font_spans(value: &str, depth: &mut usize) -> String {
    let mut output = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(start) = rest.find("&lt;") {
        output.push_str(&rest[..start]);
        rest = &rest[start..];
        let Some(end_rel) = rest.find("&gt;") else { break };
        if let Some(next_lt) = rest[4..end_rel].find("&lt;") {
            output.push_str(&rest[..4 + next_lt]);
            rest = &rest[4 + next_lt..];
            continue;
        }
        let end = end_rel + "&gt;".len();
        let token = rest[..end].replace("&quot;", "\"");
        let style = token
            .strip_prefix("&lt;span style=\"")
            .and_then(|token| token.strip_suffix("\"&gt;"));
        let valid = style.is_some_and(|style| {
            if let Some(family) = style.strip_prefix("font-family:") {
                !family.is_empty()
                    && family.chars().count() <= 100
                    && family
                        .chars()
                        .all(|c| c.is_alphanumeric() || matches!(c, ' ' | '_' | '.' | '-'))
            } else if let Some(size) = style
                .strip_prefix("font-size:")
                .and_then(|size| size.strip_suffix("pt"))
            {
                !size.is_empty()
                    && size.bytes().all(|c| c.is_ascii_digit() || c == b'.')
                    && size
                        .parse::<f32>()
                        .is_ok_and(|size| (1.0..=512.0).contains(&size))
            } else {
                false
            }
        });
        if valid {
            output.push_str(&format!("<span style=\"{}\">", style.unwrap()));
            *depth += 1;
        } else if token == "&lt;/span&gt;" && *depth > 0 {
            output.push_str("</span>");
            *depth -= 1;
        } else {
            output.push_str(&rest[..end]);
        }
        rest = &rest[end..];
    }
    output.push_str(rest);
    output
}

pub(crate) fn math_parse_options() -> markdown::ParseOptions {
    let mut options = markdown::ParseOptions::gfm();
    options.constructs.math_text = true;
    options.constructs.math_flow = true;
    options
}

fn math_options() -> markdown::Options {
    markdown::Options {
        parse: math_parse_options(),
        compile: markdown::CompileOptions::gfm(),
    }
}

fn count_visible_words(
    node: &Node,
    counter: &mut WordCounter,
    grids: &std::collections::BTreeMap<usize, grid_table::GridBlock>,
    notes: &HashSet<String>,
) {
    if matches!(node, Node::Paragraph(_) | Node::Table(_)) {
        if let Some(grid) = node
            .position()
            .and_then(|position| grids.get(&position.start.offset))
        {
            for cell in grid.table.rows.iter().flat_map(|row| &row.cells) {
                counter.boundary();
                if let Ok(document) = grid_table::parse(&cell.source, Some(notes)) {
                    count_visible_words(&document.root, counter, &document.grids, notes);
                }
            }
            counter.boundary();
            return;
        }
    }
    if let Some(children) = node.children() {
        // Inline marks and links preserve word continuity; blocks separate words.
        let inline = matches!(
            node,
            Node::Emphasis(_)
                | Node::Strong(_)
                | Node::Delete(_)
                | Node::Link(_)
                | Node::LinkReference(_)
        );
        if !inline {
            counter.boundary();
        }
        for child in children {
            count_visible_words(child, counter, grids, notes);
        }
        if !inline {
            counter.boundary();
        }
        return;
    }

    match node {
        Node::Text(node) => counter.push_str(&node.value),
        Node::InlineCode(node) => counter.push_str(&node.value),
        Node::Code(node) => {
            counter.boundary();
            counter.push_str(&node.value);
            counter.boundary();
        }
        Node::InlineMath(node) => count_atomic_words(&node.value, counter),
        Node::Math(node) => count_atomic_words(&node.value, counter),
        Node::Image(node) => count_atomic_words(&node.alt, counter),
        Node::ImageReference(node) => count_atomic_words(&node.alt, counter),
        Node::Break(_) => counter.boundary(),
        Node::Html(node)
            if matches!(
                node.value.trim().to_ascii_lowercase().as_str(),
                "<br>" | "<br/>" | "<br />"
            ) =>
        {
            counter.boundary();
        }
        Node::Html(node) => {
            if let Some(block) = super::paper_block::parse(&node.value) {
                if block.tag == "authors" {
                    if let Some(authors) = super::authors::parse(block.body) {
                        for author in authors.people {
                            count_atomic_words(&author.name, counter);
                        }
                        for (_, affiliation) in authors.affiliations {
                            count_atomic_words(&affiliation, counter);
                        }
                    }
                } else if let Ok(document) = grid_table::parse(block.body, Some(notes)) {
                    count_visible_words(&document.root, counter, &document.grids, notes);
                }
            } else {
                html_table::count_words(&node.value, counter);
            }
        }
        _ => {}
    }
}

fn count_atomic_words(text: &str, counter: &mut WordCounter) {
    counter.boundary();
    counter.push_str(text);
    counter.boundary();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_count_matches_shared_plain_text_cases() {
        let cases: serde_json::Value =
            serde_json::from_str(include_str!("../../tests/fixtures/word_counts.json")).unwrap();
        for case in cases.as_array().unwrap() {
            let source = case["text"].as_str().unwrap();
            assert_eq!(
                ParserGateway::markdown_rs().word_count(source),
                case["count"].as_u64().unwrap() as usize,
                "{source:?}"
            );
            assert_eq!(
                ParserGateway::markdown_rs().plain_text_word_count(source),
                case["count"].as_u64().unwrap() as usize,
                "plain text: {source:?}"
            );
        }
    }

    #[test]
    fn word_count_preserves_inline_words_and_separates_blocks() {
        let cases: serde_json::Value = serde_json::from_str(include_str!(
            "../../tests/fixtures/word_count_documents.json"
        ))
        .unwrap();
        for case in cases.as_array().unwrap() {
            let source = case["markdown"].as_str().unwrap();
            let expected = case["count"].as_u64().unwrap() as usize;
            assert_eq!(
                ParserGateway::markdown_rs().word_count(source),
                expected,
                "{source:?}"
            );
            assert_eq!(
                ParserGateway::markdown_rs().plain_text_word_count(case["text"].as_str().unwrap()),
                expected,
                "selected text: {source:?}"
            );
        }
    }

    #[test]
    fn renders_font_spans_and_preserves_other_inline_formatting() {
        let source = r#"前<span style="font-family:宋体"><span style="font-size:18pt">**正文** `code`</span></span>后"#;
        let html = ParserGateway::markdown_rs().render_html(source).unwrap();
        assert!(html.contains(r#"<span style="font-family:宋体"><span style="font-size:18pt"><strong>正文</strong> <code>code</code></span></span>"#), "{html}");
        assert_eq!(ParserGateway::markdown_rs().word_count(source), 5);
    }

    #[test]
    fn font_spans_do_not_allow_css_injection_or_format_code_examples() {
        for source in [
            r#"<span style="font-family:Arial;color:red">正文</span>"#,
            r#"<span style="font-size:999pt">正文</span>"#,
            r#"`<span style="font-size:18pt">正文</span>`"#,
        ] {
            let html = ParserGateway::markdown_rs().render_html(source).unwrap();
            assert!(!html.contains("<span style="), "{html}");
            assert!(html.contains("&lt;span"), "{html}");
        }
    }

    #[test]
    fn font_spans_survive_preceding_less_than_and_leave_html_attributes_escaped() {
        let parser = ParserGateway::markdown_rs();
        let html = parser
            .render_html(r#"a < b <span style="font-size:18pt">大字</span>"#)
            .unwrap();
        assert_eq!(
            html,
            r#"<p>a &lt; b <span style="font-size:18pt">大字</span></p>"#
        );

        let br_img = parser.render_html("![a<br>b](img.png)").unwrap();
        assert!(br_img.contains(r#"alt="a&lt;br&gt;b""#), "{br_img}");
        assert!(!br_img.contains("alt=\"a<br>b\""), "{br_img}");

        let span_img = parser
            .render_html(r#"![<span style="font-size:18pt">x</span>](img.png)"#)
            .unwrap();
        assert!(span_img.contains(r#"alt="&lt;span style=&quot;font-size:18pt&quot;&gt;x&lt;/span&gt;""#), "{span_img}");
        assert!(!span_img.contains(r#"<span style="font-size:18pt">"#), "{span_img}");
    }

    #[test]
    fn paragraph_metadata_targets_exact_enclosing_tag_with_nested_lists_and_existing_attrs() {
        let parser = ParserGateway::markdown_rs();
        // A nested sublist precedes the metadata-bearing loose paragraph inside the second <li>.
        let nested = "- 前项\n\n- 外项\n\n  - 子项\n\n  续段<!-- infinite-editor:align=center --><!-- infinite-editor:list-indent=1 -->";
        let html = parser.render_html(nested).unwrap();
        assert!(html.contains("<li>\n<p>前项</p>\n</li>"), "{html}");
        assert!(html.contains("<li>子项</li>"), "{html}");
        assert!(
            html.contains(r#"<li style="margin-inline-start:2em;">"#),
            "{html}"
        );
        assert!(
            html.contains(r#"<p style="text-align:center;text-align-last:auto;">续段</p>"#),
            "{html}"
        );
        assert!(!html.contains("infinite-editor:"), "{html}");

        // Multiple styled paragraphs in one <li> merge styles onto the enclosing <li> without leaking to siblings.
        let merged = "- 兄弟\n\n- 第一段<!-- infinite-editor:align=right --><!-- infinite-editor:list-indent=1 -->\n\n  第二段<!-- infinite-editor:align=center --><!-- infinite-editor:list-indent=2 -->";
        let merged_html = parser.render_html(merged).unwrap();
        assert!(
            merged_html.contains("<li>\n<p>兄弟</p>\n</li>"),
            "{merged_html}"
        );
        assert!(
            merged_html.contains(r#"<li style="margin-inline-start:2em;margin-inline-start:4em;">"#),
            "{merged_html}"
        );
        assert!(
            merged_html.contains(r#"<p style="text-align:right;text-align-last:auto;">第一段</p>"#),
            "{merged_html}"
        );
        assert!(
            merged_html.contains(r#"<p style="text-align:center;text-align-last:auto;">第二段</p>"#),
            "{merged_html}"
        );
        // Existing attributes on an enclosing tag (e.g., task list <li class="task-list-item">) stay intact.
        let injected = render_paragraph_metadata(
            r#"<li>兄弟</li><li class="task">任务&lt;!-- infinite-editor:list-indent=1 --&gt;</li>"#,
        );
        assert_eq!(
            injected,
            r#"<li>兄弟</li><li class="task" style="margin-inline-start:2em;">任务</li>"#
        );
    }

    #[test]
    fn renders_paragraph_alignment() {
        for align in ["left", "center", "right", "justify"] {
            let source = format!("正文<!-- infinite-editor:align={align} -->");
            let html = ParserGateway::markdown_rs().render_html(&source).unwrap();
            assert!(html.contains(&format!("text-align:{align}")), "{html}");
            assert!(!html.contains("infinite-editor:align"));
        }
    }

    #[test]
    fn renders_body_and_list_indentation_with_alignment() {
        let parser = ParserGateway::markdown_rs();
        for (source, tag, level) in [
            ("正文<!-- infinite-editor:indent=2 -->", "p", 4),
            ("## 标题<!-- infinite-editor:indent=1 -->", "h2", 2),
            ("- 项<!-- infinite-editor:list-indent=1 -->\n- 后", "li", 2),
            (
                "- 项<!-- infinite-editor:list-indent=1 -->\n  - 子\n- 后",
                "li",
                2,
            ),
            (
                "- 项<!-- infinite-editor:list-indent=1 -->\n\n- 后",
                "li",
                2,
            ),
        ] {
            let html = parser.render_html(source).unwrap();
            assert!(
                html.contains(&format!("<{tag} style=\"margin-inline-start:{level}em;\">")),
                "{html}"
            );
            assert!(!html.contains("infinite-editor:"), "{html}");
        }
        let html = parser
            .render_html(
                "正文<!-- infinite-editor:align=center --><!-- infinite-editor:indent=2 -->",
            )
            .unwrap();
        assert!(
            html.contains("text-align:center;text-align-last:auto;margin-inline-start:4em;"),
            "{html}"
        );
        assert!(!html.contains("infinite-editor:"), "{html}");
        assert_eq!(
            parser.word_count("正文<!-- infinite-editor:indent=2 -->"),
            2
        );
    }

    #[test]
    fn renders_list_continuations_without_a_second_heading() {
        let parser = ParserGateway::markdown_rs();
        for source in [
            "7. &nbsp;<!-- infinite-editor:continuation=1 -->\n   - 后续子项\n8. 后续编号",
            "7. &nbsp;<!-- infinite-editor:continuation=1 -->\n\n   - 后续子项\n\n8. 后续编号",
        ] {
            let html = parser.render_html(source).unwrap();
            assert!(!html.contains("infinite-editor:"), "{html}");
            assert!(html.contains("list-style:none;"), "{html}");
            assert!(html.contains("<ol start=\"7\">"), "{html}");
            assert!(html.contains("后续子项"), "{html}");
            assert!(html.contains("后续编号"), "{html}");
            assert!(
                html.contains("display:none;") || !html.contains('\u{a0}'),
                "{html}"
            );
        }
    }

    #[test]
    fn indentation_metadata_only_formats_block_suffixes() {
        let parser = ParserGateway::markdown_rs();
        for source in [
            "`<!-- infinite-editor:indent=2 -->`",
            "```\n正文<!-- infinite-editor:indent=2 -->\n```",
            "前<!-- infinite-editor:indent=2 -->后",
            "正文<!-- infinite-editor:indent=-1 -->",
            "正文<!-- infinite-editor:indent=red -->",
            "正文<!-- infinite-editor:indent=00 -->",
        ] {
            let html = parser.render_html(source).unwrap();
            assert!(!html.contains("margin-inline-start:"), "{html}");
        }
    }

    #[test]
    fn renders_common_markdown_to_html() {
        let html = ParserGateway::markdown_rs()
            .render_html("# 标题\n\n这是 **粗体** 和 `代码`。")
            .expect("普通 Markdown 应能完成渲染");

        assert!(html.contains("<h1>标题</h1>"));
        assert!(html.contains("<strong>粗体</strong>"));
        assert!(html.contains("<code>代码</code>"));
    }

    #[test]
    fn typora_preview_supports_space_and_explicit_html_hard_breaks() {
        let parser = ParserGateway::markdown_rs();
        let spaces = parser
            .render_html("第一行  \n第二行")
            .expect("行尾空格应作为普通正文渲染");
        let explicit = parser
            .render_html("第一行<br/>第二行")
            .expect("显式 br 应渲染为换行");

        assert!(spaces.contains("<br"), "{spaces}");
        assert!(!spaces.contains("<br>\n"), "{spaces}");
        assert!(!spaces.contains("<br />\n"), "{spaces}");
        assert!(explicit.contains("<br"), "{explicit}");
    }

    #[test]
    fn typora_preview_keeps_one_visual_line_for_soft_and_hard_breaks() {
        let parser = ParserGateway::markdown_rs();
        let soft = parser.render_html("甲\n乙").expect("软换行应可渲染");
        let hard = parser
            .render_html("甲  \n乙")
            .expect("双空格硬换行应可渲染");

        assert!(soft.contains("甲\n乙"), "{soft}");
        assert!(
            hard.contains("甲<br>乙") || hard.contains("甲<br />乙"),
            "{hard}"
        );
    }

    #[test]
    fn renders_composed_gfm_marks() {
        let html = ParserGateway::markdown_rs()
            .render_html("~~**同时加粗和删除**~~")
            .expect("GFM 组合格式应能渲染");

        assert!(html.contains("<del><strong>同时加粗和删除</strong></del>"));
    }

    #[test]
    fn renders_gfm_tables_with_the_same_dialect_as_the_editor() {
        let html = ParserGateway::markdown_rs()
            .render_html("| 列 |\n| --- |\n| 值 |")
            .expect("GFM 表格应能渲染");

        assert!(html.contains("<table>"), "{html}");
        assert!(html.contains("<td>值</td>"), "{html}");
    }

    #[test]
    fn renders_complex_tables_and_keeps_unrelated_html_escaped() {
        let source = r#"<table onclick="ignore()"><colgroup><col style="width:40%"><col style="width:60%"></colgroup>
<tbody><tr><td rowspan="2" style="text-align:center;position:absolute"><p>First <strong>paragraph</strong></p><p>Second paragraph</p><ul><li>List item</li></ul><script>hidden</script></td><td><a href="javascript:ignore()">Unsafe link</a></td></tr>
<tr><td><img src="document.assets/logo.png" alt="Logo" onerror="ignore()"></td></tr></tbody></table>

<div>Raw markup</div>

```html
<table><tr><td>Code example</td></tr></table>
```"#;
        let parser = ParserGateway::markdown_rs();
        let html = parser.render_html(source).unwrap();
        assert!(html.contains(r#"<td rowspan="2" style="text-align:center"><p>First <strong>paragraph</strong></p><p>Second paragraph</p><ul><li>List item</li></ul></td>"#), "{html}");
        assert!(html.contains(r#"<col style="width:40%">"#), "{html}");
        assert!(
            html.contains(r#"<img src="document.assets/logo.png" alt="Logo">"#),
            "{html}"
        );
        assert!(html.contains("&lt;div&gt;Raw markup&lt;/div&gt;"), "{html}");
        assert!(
            html.contains("&lt;table&gt;&lt;tr&gt;&lt;td&gt;Code example"),
            "{html}"
        );
        for removed in [
            "onclick",
            "onerror",
            "javascript:",
            "position:absolute",
            "hidden",
        ] {
            assert!(!html.contains(removed), "{removed}: {html}");
        }
        assert_eq!(parser.word_count(source), 11);
    }

    #[test]
    fn renders_a_table_inside_a_quote_and_keeps_following_markdown() {
        let html = ParserGateway::markdown_rs()
            .render_html("> <table>\n> <tr><td><p>Inside</p></td></tr>\n> </table>\n\nOutside")
            .unwrap();
        assert!(html.contains("<table>"), "{html}");
        assert!(html.contains("</blockquote>\n<p>Outside</p>"), "{html}");
    }

    #[test]
    fn recognizes_inline_and_display_math() {
        let parser = ParserGateway::markdown_rs();
        let html = parser
            .render_html("质能方程 $E=mc^2$。\n\n$$\n\\ce{2H2 + O2 -> 2H2O}\n$$")
            .expect("数学 Markdown 应能渲染为 KaTeX 挂载节点");

        assert!(
            html.contains(r#"class="language-math math-inline""#),
            "{html}"
        );
        assert!(
            html.contains(r#"class="language-math math-display""#),
            "{html}"
        );
    }

    #[test]
    fn default_renderer_does_not_pass_raw_html_through() {
        let html = ParserGateway::markdown_rs()
            .render_html("<script>alert('xss')</script>")
            .expect("危险 HTML 也应被安全地处理");

        assert!(!html.contains("<script>"));
        assert!(html.contains("&lt;script&gt;"));
    }

    #[test]
    fn default_renderer_filters_dangerous_link_protocols() {
        let html = ParserGateway::markdown_rs()
            .render_html("[危险链接](javascript:alert(1))")
            .expect("危险协议应被安全地处理");

        assert!(!html.contains("javascript:"));
        assert!(html.contains("危险链接"));
    }

    #[test]
    fn counts_visible_words_without_markdown_or_whitespace() {
        let source = "# 标题\n\n这是 **粗体** 和 [链接](https://example.com)。\n\n```rust\nfn main() {}\n```";

        assert_eq!(ParserGateway::markdown_rs().word_count(source), 13);
    }

    #[test]
    fn counts_table_text_and_image_alt_text() {
        let source = "| 名称 | 值 |\n| --- | --- |\n| 图片 | ![风景](view.png) |";

        assert_eq!(ParserGateway::markdown_rs().word_count(source), 7);
    }
}
