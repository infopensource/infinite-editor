//! Recognize academic front matter as Markdown without enabling arbitrary HTML.
use markdown::mdast::{Html, Node};
use std::borrow::Cow;

pub(super) struct PaperBlock<'a> {
    pub tag: &'static str,
    pub title: Option<&'a str>,
    pub body: &'a str,
}

pub(super) fn might_contain(source: &str) -> bool {
    source.contains("<abstract") || source.contains("<author")
}

fn closing(tag: &str) -> &'static str {
    match tag {
        "authors" => "</authors>",
        "author" => "</author>",
        _ => "</abstract>",
    }
}

fn opening(source: &str) -> Option<(&'static str, Option<&str>, &str)> {
    for (tag, marker) in [("authors", "<authors>"), ("author", "<author>")] {
        if let Some(body) = source.strip_prefix(marker) {
            return Some((tag, None, body));
        }
    }
    let rest = source.strip_prefix("<abstract")?;
    if let Some(body) = rest.strip_prefix('>') {
        return Some(("abstract", None, body));
    }
    let rest = rest
        .strip_prefix([' ', '\t'])?
        .trim_start_matches([' ', '\t']);
    let rest = rest.strip_prefix("title")?.trim_start_matches([' ', '\t']);
    let rest = rest.strip_prefix('=')?.trim_start_matches([' ', '\t']);
    let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let (title, rest) = rest[1..].split_once(quote)?;
    if title.contains(['\r', '\n', '\0']) {
        return None;
    }
    Some((
        "abstract",
        Some(title),
        rest.trim_start_matches([' ', '\t']).strip_prefix('>')?,
    ))
}

pub(super) fn parse(source: &str) -> Option<PaperBlock<'_>> {
    let (tag, title, rest) = opening(source.trim())?;
    let body = rest.strip_suffix(closing(tag))?;
    // Front matter is top-level. Reject recursive wrappers in the body.
    if body.contains(closing(tag))
        || body
            .match_indices('<')
            .any(|(offset, _)| opening(&body[offset..]).is_some())
    {
        return None;
    }
    Some(PaperBlock {
        tag,
        title,
        body: body.trim(),
    })
}

pub(super) fn decode_entities(value: &str) -> Cow<'_, str> {
    if !value.contains('&') {
        return Cow::Borrowed(value);
    }
    let mut output = String::with_capacity(value.len());
    let mut parts = value.split('&');
    output.push_str(parts.next().unwrap());
    for part in parts {
        let entity = [
            ("amp;", '&'),
            ("quot;", '"'),
            ("apos;", '\''),
            ("#39;", '\''),
            ("lt;", '<'),
            ("gt;", '>'),
        ]
        .into_iter()
        .find_map(|(name, character)| part.strip_prefix(name).map(|tail| (character, tail)));
        let (character, tail) = entity.unwrap_or(('&', part));
        output.push(character);
        output.push_str(tail);
    }
    Cow::Owned(output)
}

pub(super) fn coalesce(root: &mut Node, source: &str) {
    if !might_contain(source) {
        return;
    }
    let Some(children) = root.children_mut() else {
        return;
    };
    let last_abstract = source.rfind("</abstract>");
    let last_author = source.rfind("</author>");
    let last_authors = source.rfind("</authors>");
    let mut input = std::mem::take(children).into_iter();
    while let Some(node) = input.next() {
        let Some(position) = node.position().cloned() else {
            children.push(node);
            continue;
        };
        let start = position.start.offset;
        let end = position.end.offset.min(source.len());
        // Code nodes and tags embedded in prose must stay literal.
        if !matches!(node, Node::Html(_) | Node::Paragraph(_)) {
            children.push(node);
            continue;
        }
        let Some((tag, _, body_start)) = opening(&source[start..]) else {
            children.push(node);
            continue;
        };
        let body_offset = source.len() - body_start.len();
        let last_close = match tag {
            "authors" => last_authors,
            "author" => last_author,
            _ => last_abstract,
        };
        if !last_close.is_some_and(|offset| body_offset <= offset) {
            children.push(node);
            continue;
        }
        let delimiter = closing(tag);
        let close = body_offset + body_start.find(delimiter).unwrap() + delimiter.len();
        // Only consume complete blocks. A suffix sharing a paragraph with
        // the closing tag is outside the supported block syntax.
        let candidate_end = if close <= end {
            Some(position.end.clone())
        } else {
            input.as_slice().iter().find_map(|next| {
                next.position()
                    .filter(|p| p.end.offset >= close)
                    .map(|p| p.end.clone())
            })
        };
        let Some(candidate_end) = candidate_end else {
            children.push(node);
            continue;
        };
        let candidate = &source[start..candidate_end.offset.min(source.len())];
        if parse(candidate).is_none() {
            children.push(node);
            continue;
        }
        while input.as_slice().first().is_some_and(|next| {
            next.position()
                .is_some_and(|p| p.start.offset < candidate_end.offset)
        }) {
            input.next();
        }
        let mut position = position;
        position.end = candidate_end;
        children.push(Node::Html(Html {
            value: candidate.into(),
            position: Some(position),
        }));
    }
}

#[cfg(test)]
mod tests {
    use crate::engine::{document_html::render_html_with_page_breaks, ParserGateway};

    #[test]
    fn author_is_rendered_as_front_matter_with_safe_markdown_and_source_offsets() {
        let source = "# Research\n\n<author>\n\n**林晨¹**, Sam Lee²\n\n¹ Example University\n\n[Correspondence](mailto:editor@example.org)\n\n</author>\n\n<abstract>Summary.</abstract>";
        let html = render_html_with_page_breaks(source).unwrap();
        assert!(html.contains("data-paper-author=\"true\""), "{html}");
        assert!(html.contains("<strong>林晨¹</strong>"), "{html}");
        assert!(
            html.contains("href=\"mailto:editor@example.org\""),
            "{html}"
        );
        assert!(html.contains("data-paper-abstract=\"true\""), "{html}");
        let parser = ParserGateway::markdown_rs();
        let doc = parser.parse_infinite_ast(source).unwrap();
        let json = serde_json::to_value(&doc).unwrap();
        assert_eq!(json["children"][1]["syntax"], "author");
        let range = &doc
            .source_map
            .iter()
            .find(|range| range.path == [1])
            .unwrap();
        assert_eq!(range.from, source.find("<author>").unwrap());
        assert_eq!(
            range.to,
            source[..source.find("</author>").unwrap() + 9]
                .encode_utf16()
                .count()
        );
        assert_eq!(parser.word_count("<author>Lin Chen</author>"), 2);
        for literal in [
            "<author onclick=\"evil()\">Lin</author>",
            "<author>unclosed",
            "```html\n<author>Lin</author>\n```",
        ] {
            let html = render_html_with_page_breaks(literal).unwrap();
            assert!(!html.contains("data-paper-author"), "{html}");
        }
    }

    #[test]
    fn abstract_is_safe_markdown_in_preview_and_export_and_keeps_ast_ranges() {
        for source in [
            "<abstract>中文 **摘要** and $x$.</abstract>",
            "<abstract>\n中文 **摘要** and $x$.\n</abstract>",
            "<abstract>\n\n中文 **摘要** and $x$.\n\nSecond paragraph.\n\n</abstract>",
        ] {
            let html = render_html_with_page_breaks(source).unwrap();
            assert!(html.contains("data-paper-abstract=\"true\""), "{html}");
            assert!(html.contains("<strong>摘要</strong>"), "{html}");
            assert!(html.contains("math-inline"), "{html}");
            let ast = ParserGateway::markdown_rs()
                .parse_infinite_ast(source)
                .unwrap();
            let json = serde_json::to_value(&ast).unwrap();
            assert_eq!(json["children"][0]["syntax"], "abstract");
            assert_eq!(ast.source_map[0].from, 0);
            assert_eq!(ast.source_map[0].to, source.encode_utf16().count());
        }
        let html =
            render_html_with_page_breaks("<abstract>\n\n<script>alert(1)</script>\n\n</abstract>")
                .unwrap();
        assert!(!html.contains("<script>"), "{html}");
        assert!(html.contains("&lt;script&gt;"), "{html}");
    }

    #[test]
    fn custom_abstract_titles_are_escaped_without_changing_body_or_defaults() {
        let source =
            r#"<abstract title="方法 &amp; &quot;发现&quot; &lt;研究&gt;">**内容**</abstract>"#;
        let html = render_html_with_page_breaks(source).unwrap();
        assert!(
            html.contains(r#"data-abstract-title="方法 &amp; &quot;发现&quot; &lt;研究&gt;""#),
            "{html}"
        );
        assert!(html.contains("<strong>内容</strong>"), "{html}");
        let empty =
            render_html_with_page_breaks(r#"<abstract title="">Summary.</abstract>"#).unwrap();
        assert!(empty.contains("data-paper-abstract"));
        assert!(!empty.contains("data-abstract-title"));
        let marker = render_html_with_page_breaks(
            r#"<abstract title="<!-- infinite-editor:page-break -->">Body</abstract>"#,
        )
        .unwrap();
        assert!(marker.contains("data-abstract-title"), "{marker}");
        assert!(
            !marker.contains("class=\"infinite-page-break\""),
            "{marker}"
        );
    }

    #[test]
    fn code_unclosed_and_attributed_tags_do_not_become_abstracts() {
        for source in [
            "```html\n<abstract>Literal</abstract>\n```",
            "`<abstract>Literal</abstract>`",
            "<abstract onclick=\"evil()\">text</abstract>",
            "<abstract title=\"Title\" onclick=\"evil()\">text</abstract>",
            "<abstract>\n\nNo closing tag",
            "<abstract>outer <abstract>inner</abstract></abstract>",
        ] {
            let html = render_html_with_page_breaks(source).unwrap();
            assert!(!html.contains("data-paper-abstract"), "{html}");
        }
    }

    #[test]
    fn abstract_resolves_external_references_and_counts_visible_text() {
        let source = "<abstract>\n\nSee [paper][ref] and note[^f1].\n\n</abstract>\n\n[ref]: https://example.org\n\n[^f1]: A note.";
        let html = render_html_with_page_breaks(source).unwrap();
        assert!(html.contains("href=\"https://example.org\""), "{html}");
        assert!(html.contains("data-footnote-reference=\"f1\""), "{html}");
        let parser = ParserGateway::markdown_rs();
        assert_eq!(
            parser.word_count("<abstract>First **second** 中文</abstract>"),
            parser.word_count("First **second** 中文")
        );
    }
}
