/// Apply our exact trailing cell-alignment comments after Markdown has escaped
/// HTML. Keep GFM column alignment and all text intact; never enable raw HTML.
pub(super) fn render_cell_alignment(html: &str) -> String {
    let mut output = html.to_owned();
    let mut cursor = 0;
    while let Some(relative) = output[cursor..].find("<t") {
        let start = cursor + relative;
        let rest = &output[start..];
        let tag = if rest.starts_with("<td>") || rest.starts_with("<td ") {
            "td"
        } else if rest.starts_with("<th>") || rest.starts_with("<th ") {
            "th"
        } else {
            cursor = start + 2;
            continue;
        };
        let Some(open_end) = rest.find('>').map(|offset| start + offset) else {
            break;
        };
        let closing = format!("</{tag}>");
        let Some(end) = output[open_end + 1..]
            .find(&closing)
            .map(|offset| open_end + 1 + offset)
        else {
            break;
        };
        let content = &output[open_end + 1..end];
        let matched = ["left", "center", "right", "justify"]
            .into_iter()
            .find_map(|align| {
                let marker = format!("&lt;!-- infinite-editor:align={align} --&gt;");
                content.ends_with(&marker).then_some((align, marker.len()))
            });
        if let Some((align, length)) = matched {
            output.replace_range(end - length..end, "");
            let style = if let Some(offset) = output[start..open_end].find(" style=\"") {
                let value = format!("text-align:{align};text-align-last:auto;");
                output.insert_str(start + offset + 8, &value);
                value
            } else {
                let value = format!(" style=\"text-align:{align};text-align-last:auto;\"");
                output.insert_str(open_end, &value);
                value
            };
            cursor = end - length + style.len() + closing.len();
        } else {
            cursor = end + closing.len();
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::render_cell_alignment;
    use crate::engine::ParserGateway;

    #[test]
    fn markdown_rendering_keeps_cell_overrides_and_other_column_defaults() {
        let parser = ParserGateway::markdown_rs();
        for alignment in ["left", "center", "right", "justify"] {
            let markdown = format!("| 甲 | 乙 |\n| :--- | ---: |\n| 正文<!-- infinite-editor:align={alignment} --> | 保留 |");
            let html = parser.render_html(&markdown).unwrap();
            assert!(html.contains(&format!("<td align=\"left\" style=\"text-align:{alignment};text-align-last:auto;\">正文</td>")), "{html}");
            assert!(html.contains("<td align=\"right\">保留</td>"), "{html}");
            assert!(!html.contains("infinite-editor:align"), "{html}");
            assert_eq!(
                parser.word_count(&markdown),
                parser.word_count("| 甲 | 乙 |\n| :--- | ---: |\n| 正文 | 保留 |")
            );
        }
    }

    #[test]
    fn overrides_column_alignment_without_enabling_html() {
        let source = "<table><tr><th align=\"right\">标题&lt;!-- infinite-editor:align=center --&gt;</th></tr><tr><td>正文&lt;!-- infinite-editor:align=justify --&gt;</td><td>&lt;script&gt;内容&lt;/script&gt;</td></tr></table>";
        let output = render_cell_alignment(source);
        assert!(output.contains(
            "<th align=\"right\" style=\"text-align:center;text-align-last:auto;\">标题</th>"
        ));
        assert!(output.contains("<td style=\"text-align:justify;text-align-last:auto;\">正文</td>"));
        assert!(output.contains("&lt;script&gt;内容&lt;/script&gt;"));
        assert!(!output.contains("infinite-editor:align"));
    }

    #[test]
    fn ignores_invalid_nontrailing_and_code_markers() {
        for content in [
            "&lt;!-- infinite-editor:align=evil --&gt;",
            "&lt;!-- infinite-editor:align=center --&gt;后续文字",
            "<code>&lt;!-- infinite-editor:align=center --&gt;</code>",
        ] {
            let html = format!("<table><tr><td>{content}</td></tr></table>");
            assert_eq!(render_cell_alignment(&html), html);
        }
    }
}
