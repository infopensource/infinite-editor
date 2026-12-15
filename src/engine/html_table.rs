use kuchikiki::{traits::TendrilSink, Attributes, NodeRef};
use markdown::mdast::Node;
use std::collections::HashSet;

use super::{math_parse_options, word_count::WordCounter};

pub(super) fn looks_like_table(source: &str) -> bool {
    let source = source.trim();
    source
        .as_bytes()
        .get(..6)
        .is_some_and(|tag| tag.eq_ignore_ascii_case(b"<table"))
        && source
            .as_bytes()
            .get(6)
            .is_some_and(|&c| c == b'>' || c.is_ascii_whitespace())
        && source
            .as_bytes()
            .get(source.len().saturating_sub(8)..)
            .is_some_and(|end| end.eq_ignore_ascii_case(b"</table>"))
}

fn parse_table(source: &str) -> Option<NodeRef> {
    if !looks_like_table(source) {
        return None;
    }
    let document = kuchikiki::parse_html().one(source).document_node;
    let body = document.select_first("body").ok()?;
    let mut nodes = body.as_node().children().filter(|node| {
        node.as_element().is_some()
            || node
                .as_text()
                .is_some_and(|text| !text.borrow().trim().is_empty())
    });
    let table = nodes.next()?;
    (table.as_element()?.name.local.as_ref() == "table"
        && nodes.next().is_none()
        && table.select_first("td,th").is_ok())
    .then_some(table)
}

fn write_escaped(output: &mut String, value: &str) {
    for c in value.chars() {
        match c {
            '&' => output.push_str("&amp;"),
            '<' => output.push_str("&lt;"),
            '>' => output.push_str("&gt;"),
            '"' => output.push_str("&quot;"),
            _ => output.push(c),
        }
    }
}

fn attribute(output: &mut String, name: &str, value: &str) {
    output.push(' ');
    output.push_str(name);
    output.push_str("=\"");
    write_escaped(output, value);
    output.push('"');
}

fn note_definition(node: &NodeRef) -> Option<(String, NodeRef)> {
    let element = node.as_element()?;
    if element.name.local.as_ref() != "section" {
        return None;
    }
    let attributes = element.attributes.borrow();
    let identifier = attributes
        .get("data-footnote-definition")
        .filter(|id| !id.is_empty())?;
    let body = node.children().find(|child| {
        child.as_element().is_some_and(|element| {
            element.name.local.as_ref() == "div"
                && element.attributes.borrow().get("data-footnote-content") == Some("true")
        })
    })?;
    Some((identifier.to_owned(), body))
}

fn collect_table_notes(node: &NodeRef, identifiers: &mut HashSet<String>) {
    let Some(element) = node.as_element() else {
        return;
    };
    if discarded(element.name.local.as_ref()) {
        return;
    }
    if let Some((identifier, _)) = note_definition(node) {
        identifiers.insert(identifier);
    }
    for child in node.children() {
        collect_table_notes(&child, identifiers);
    }
}

pub(super) fn collect_source_notes(source: &str, identifiers: &mut HashSet<String>) {
    if source.contains("data-footnote-definition") {
        if let Some(table) = parse_table(source) {
            let mut local = HashSet::new();
            collect_table_notes(&table, &mut local);
            identifiers.extend(
                local
                    .into_iter()
                    .map(|id| id.to_lowercase().to_uppercase().to_lowercase()),
            );
        }
    }
}

fn write_note_reference(output: &mut String, identifier: &str) {
    output.push_str("<sup");
    attribute(output, "data-footnote-reference", identifier);
    output.push_str(" class=\"footnote-reference\">[");
    write_escaped(
        output,
        super::document_html::visible_note_identifier(identifier),
    );
    output.push_str("]</sup>");
}

fn write_note_text(output: &mut String, text: &str, identifiers: &HashSet<String>) {
    let mut cursor = 0;
    let mut written = 0;
    while let Some(relative) = text[cursor..].find("[^") {
        let start = cursor + relative;
        cursor = start + 2;
        if text[..start].ends_with('\\') {
            continue;
        }
        let escaped = text[cursor..].starts_with('\\');
        let label_start = cursor + usize::from(escaped);
        let end = text[label_start..]
            .char_indices()
            .take(1000 - usize::from(escaped))
            .find(|&(_, c)| matches!(c, '[' | ']' | '\\' | '\r' | '\n'));
        let Some((length, ']')) = end.filter(|&(length, _)| length > 0) else {
            continue;
        };
        let label = &text[cursor..label_start + length];
        cursor = label_start + length + 1;
        if escaped && super::document_html::escaped_footnote_identifier(label).is_none() {
            continue;
        }
        let mut normalized = String::new();
        let identifier = identifiers.get(label).or_else(|| {
            for part in label.split([' ', '\t']).filter(|part| !part.is_empty()) {
                if !normalized.is_empty() {
                    normalized.push(' ');
                }
                normalized.push_str(part);
            }
            identifiers.get(&normalized.to_lowercase().to_uppercase().to_lowercase())
        });
        if let Some(identifier) = identifier {
            write_escaped(output, &text[written..start]);
            write_note_reference(output, identifier);
            written = cursor;
        }
    }
    write_escaped(output, &text[written..]);
}

fn safe_url(value: &str, image: bool) -> bool {
    if value.is_empty() || value.bytes().any(|byte| byte <= b' ' || byte == 127) {
        return false;
    }
    if let Some((prefix, data)) = value.split_once(',') {
        if image
            && matches!(
                prefix.to_ascii_lowercase().as_str(),
                "data:image/png;base64"
                    | "data:image/jpeg;base64"
                    | "data:image/gif;base64"
                    | "data:image/webp;base64"
            )
        {
            return !data.is_empty()
                && data.bytes().all(|byte| {
                    byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=')
                });
        }
    }
    let start = value.split(['/', '?', '#']).next().unwrap_or_default();
    match start.split_once(':') {
        None => true,
        Some((scheme, _)) => {
            scheme.eq_ignore_ascii_case("https")
                || scheme.eq_ignore_ascii_case("http")
                || (!image && scheme.eq_ignore_ascii_case("mailto"))
        }
    }
}

fn is_align(value: &str) -> bool {
    matches!(value, "left" | "center" | "right" | "justify")
}

fn has_color(value: &str) -> bool {
    value.len() == 7 && value.starts_with('#') && value[1..].bytes().all(|c| c.is_ascii_hexdigit())
}

fn within(value: &str, unit: &str, range: std::ops::RangeInclusive<f64>) -> bool {
    value
        .strip_suffix(unit)
        .and_then(|number| number.parse::<f64>().ok())
        .is_some_and(|number| range.contains(&number))
}

fn styles(tag: &str, attrs: &Attributes) -> String {
    let cell = matches!(tag, "td" | "th");
    let paragraph = matches!(tag, "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6");
    let mut result = Vec::new();
    for (key, value) in attrs
        .get("style")
        .unwrap_or("")
        .split(';')
        .filter_map(|item| item.split_once(':'))
    {
        let (key, value) = (key.trim(), value.trim());
        let allowed = match key {
            "text-align" => (paragraph || cell) && is_align(value),
            "vertical-align" => cell && matches!(value, "top" | "middle" | "bottom"),
            "background-color" => cell && has_color(value),
            "width" => tag == "col" && within(value, "%", 0.0..=100.0),
            "margin-inline-start" => paragraph && within(value, "em", 0.0..=200.0),
            "font-weight" => tag == "span" && matches!(value, "bold" | "600" | "700"),
            "font-style" => tag == "span" && value == "italic",
            "font-family" => {
                tag == "span"
                    && value.len() <= 128
                    && value
                        .chars()
                        .all(|c| c.is_alphanumeric() || " _.-\"'".contains(c))
            }
            "font-size" => {
                tag == "span"
                    && (within(value, "pt", 1.0..=512.0) || within(value, "px", 1.0..=682.0))
            }
            _ => false,
        };
        if allowed {
            result.push(format!("{key}:{value}"));
        }
    }
    for (old, key, validate) in [
        ("align", "text-align", is_align as fn(&str) -> bool),
        ("valign", "vertical-align", |value| {
            matches!(value, "top" | "middle" | "bottom")
        }),
        ("bgcolor", "background-color", has_color),
    ] {
        if let Some(value) = attrs.get(old).filter(|value| cell && validate(value)) {
            result.insert(0, format!("{key}:{value}"));
        }
    }
    if let Some(value) = attrs
        .get("width")
        .filter(|value| tag == "col" && within(value, "%", 0.0..=100.0))
    {
        result.insert(0, format!("width:{value}"));
    }
    result.join(";")
}

fn discarded(tag: &str) -> bool {
    matches!(
        tag,
        "script"
            | "style"
            | "iframe"
            | "object"
            | "embed"
            | "template"
            | "svg"
            | "math"
            | "noscript"
            | "textarea"
    )
}

fn render(node: &NodeRef, output: &mut String, identifiers: Option<&HashSet<String>>) {
    if let Some(text) = node.as_text() {
        let text = text.borrow();
        if let Some(identifiers) = identifiers.filter(|ids| !ids.is_empty()) {
            write_note_text(output, &text, identifiers);
        } else {
            write_escaped(output, &text);
        }
    }
    let Some(element) = node.as_element() else {
        return;
    };
    let tag = element.name.local.as_ref();
    if discarded(tag) {
        return;
    }
    if let Some((identifier, body)) = note_definition(node) {
        output.push_str("<section");
        attribute(output, "data-footnote-definition", &identifier);
        output.push_str(" class=\"footnote-definition\"><span class=\"footnote-label\">[");
        write_escaped(
            output,
            super::document_html::visible_note_identifier(&identifier),
        );
        output.push_str("]</span><div data-footnote-content=\"true\" class=\"footnote-content\">");
        for child in body.children() {
            render(&child, output, identifiers);
        }
        output.push_str("</div></section>");
        return;
    }
    let attrs = element.attributes.borrow();
    if let ("sup", Some(identifier)) = (
        tag,
        attrs
            .get("data-footnote-reference")
            .filter(|id| !id.is_empty()),
    ) {
        write_note_reference(output, identifier);
        return;
    }
    let identifiers = identifiers.filter(|_| {
        !matches!(tag, "a" | "pre" | "code" | "sup" | "kbd" | "samp")
            && !(tag == "table" && attrs.get("data-table-note-syntax") == Some("explicit"))
    });
    let math_class = match (
        tag,
        attrs.get("data-math-inline"),
        attrs.get("data-math-block"),
    ) {
        ("span", Some("true"), _) => Some("language-math math-inline"),
        ("div", _, Some("true")) => Some("language-math math-display"),
        _ => None,
    };
    if let (Some(class), Some(value)) = (math_class, attrs.get("data-math-source")) {
        output.push_str("<code");
        attribute(output, "class", class);
        output.push('>');
        write_escaped(output, value);
        output.push_str("</code>");
        return;
    }
    let allowed = matches!(
        tag,
        "table"
            | "thead"
            | "tbody"
            | "tfoot"
            | "tr"
            | "td"
            | "th"
            | "colgroup"
            | "col"
            | "caption"
            | "p"
            | "div"
            | "ul"
            | "ol"
            | "li"
            | "strong"
            | "b"
            | "em"
            | "i"
            | "del"
            | "s"
            | "strike"
            | "a"
            | "img"
            | "br"
            | "blockquote"
            | "pre"
            | "code"
            | "hr"
            | "span"
            | "sup"
            | "h1"
            | "h2"
            | "h3"
            | "h4"
            | "h5"
            | "h6"
    );
    if !allowed {
        for child in node.children() {
            render(&child, output, identifiers);
        }
        return;
    }
    if tag == "img" && !attrs.get("src").is_some_and(|value| safe_url(value, true)) {
        return;
    }
    output.push('<');
    output.push_str(tag);
    for (name, limit) in match tag {
        "td" | "th" => &[("rowspan", 65534), ("colspan", 1000)][..],
        "ol" => &[("start", 1_000_000)][..],
        _ => &[],
    } {
        if let Some(value) = attrs.get(*name).and_then(|value| value.parse::<u32>().ok()) {
            attribute(output, name, &value.min(*limit).to_string());
        }
    }
    for name in match tag {
        "a" => &["href", "title"][..],
        "img" => &["src", "alt", "title"][..],
        "li" => &["data-task-checked"][..],
        _ => &[],
    } {
        if let Some(value) = attrs
            .get(*name)
            .filter(|value| !matches!(*name, "src" | "href") || safe_url(value, tag == "img"))
        {
            attribute(output, name, value);
        }
    }
    if tag == "tr" && attrs.get("data-table-page-break-before") == Some("true") {
        attribute(output, "data-table-page-break-before", "true");
    }
    if tag == "table" {
        let classes: Vec<_> = attrs
            .get("class")
            .unwrap_or("")
            .split_ascii_whitespace()
            .filter(|class| {
                matches!(
                    *class,
                    "infinite-table-borders-outer"
                        | "infinite-table-borders-none"
                        | "infinite-table-banded"
                )
            })
            .collect();
        if !classes.is_empty() {
            attribute(output, "class", &classes.join(" "));
        }
    }
    let style = styles(tag, &attrs);
    if !style.is_empty() {
        attribute(output, "style", &style);
    }
    output.push('>');
    if !matches!(tag, "img" | "br" | "hr" | "col") {
        if let ("li", Some(checked @ ("true" | "false"))) = (tag, attrs.get("data-task-checked")) {
            output.push_str(if checked == "true" { "☑ " } else { "☐ " });
        }
        for child in node.children() {
            render(&child, output, identifiers);
        }
        output.push_str("</");
        output.push_str(tag);
        output.push('>');
    }
}

pub(super) fn prepare(
    source: &str,
    identifiers: Option<&HashSet<String>>,
) -> Option<(String, Vec<(String, String)>)> {
    if !source
        .as_bytes()
        .windows(6)
        .any(|tag| tag.eq_ignore_ascii_case(b"<table"))
    {
        return None;
    }
    let tree = markdown::to_mdast(source, &math_parse_options()).ok()?;
    let local_identifiers;
    let identifiers = match identifiers {
        Some(identifiers) => identifiers,
        None => {
            local_identifiers = tree
                .children()?
                .iter()
                .filter_map(|node| match node {
                    Node::FootnoteDefinition(note) => Some(note.identifier.clone()),
                    _ => None,
                })
                .collect();
            &local_identifiers
        }
    };
    let mut prefix = "infinite-render-table".to_string();
    while source.contains(&prefix) {
        prefix.push('x');
    }
    let mut nodes = vec![&tree];
    let mut markdown = String::new();
    let mut replacements = Vec::new();
    let mut previous = 0;
    while let Some(node) = nodes.pop() {
        if let Some(children) = node.children() {
            if !matches!(node, Node::Paragraph(_) | Node::Table(_)) {
                nodes.extend(children.iter().rev());
            }
        }
        if let Node::Html(html) = node {
            let Some(position) = &html.position else {
                continue;
            };
            let Some(table) = parse_table(&html.value) else {
                continue;
            };
            let token = format!("{prefix}-{}", replacements.len());
            markdown.push_str(&source[previous..position.start.offset]);
            markdown.push_str(&format!("<!--{token}-->"));
            previous = position.end.offset;
            let mut rendered = String::new();
            let mut embedded = HashSet::new();
            // Canonical HTML uses explicit markers. Only legacy text needs
            // lookup against embedded note definitions.
            if table
                .as_element()?
                .attributes
                .borrow()
                .get("data-table-note-syntax")
                != Some("explicit")
            {
                collect_table_notes(&table, &mut embedded);
            }
            let table_identifiers = if embedded.is_empty() {
                identifiers
            } else {
                embedded.extend(identifiers.iter().cloned());
                &embedded
            };
            render(&table, &mut rendered, Some(table_identifiers));
            replacements.push((format!("&lt;!--{token}--&gt;"), rendered));
        }
    }
    if replacements.is_empty() {
        return None;
    }
    markdown.push_str(&source[previous..]);
    Some((markdown, replacements))
}

pub(super) fn count_words(source: &str, counter: &mut WordCounter) {
    fn visit(node: &NodeRef, counter: &mut WordCounter) {
        if let Some(text) = node.as_text() {
            counter.push_str(&text.borrow());
        }
        let Some(element) = node.as_element() else {
            return;
        };
        let tag = element.name.local.as_ref();
        if discarded(tag)
            || (tag == "sup"
                && element
                    .attributes
                    .borrow()
                    .get("data-footnote-reference")
                    .is_some_and(|id| !id.is_empty()))
        {
            return;
        }
        if let Some((_, body)) = note_definition(node) {
            counter.boundary();
            visit(&body, counter);
            counter.boundary();
            return;
        }
        let block = matches!(
            tag,
            "table" | "td" | "th" | "p" | "div" | "li" | "br" | "blockquote" | "pre"
        );
        if block {
            counter.boundary();
        }
        if tag == "img" {
            counter.boundary();
            counter.push_str(element.attributes.borrow().get("alt").unwrap_or(""));
            counter.boundary();
        }
        for child in node.children() {
            visit(&child, counter);
        }
        if block {
            counter.boundary();
        }
    }
    if let Some(table) = parse_table(source) {
        visit(&table, counter);
    }
}
