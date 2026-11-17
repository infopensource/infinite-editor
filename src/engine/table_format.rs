#[derive(Default)]
struct TableFormat {
    header: bool,
    borders: String,
    banded: bool,
    widths: Vec<f64>,
}

fn table_format(value: &str) -> Option<TableFormat> {
    let fields: Vec<_> = value.split(';').collect();
    if fields.len() != 4
        || !matches!(fields[0], "0" | "1")
        || !matches!(fields[1], "all" | "outer" | "none")
        || !matches!(fields[2], "0" | "1")
    {
        return None;
    }
    let widths = if fields[3].is_empty() {
        vec![]
    } else {
        fields[3]
            .split(',')
            .map(str::parse::<f64>)
            .collect::<Result<Vec<_>, _>>()
            .ok()?
    };
    if !widths.is_empty()
        && (widths.len() > 20
            || widths
                .iter()
                .any(|width| !width.is_finite() || *width <= 0.0)
            || (widths.iter().sum::<f64>() - 100.0).abs() > 0.1)
    {
        return None;
    }
    Some(TableFormat {
        header: fields[0] == "1",
        borders: fields[1].into(),
        banded: fields[2] == "1",
        widths,
    })
}

fn cell_format(value: &str) -> Option<(usize, usize, bool, &str, &str)> {
    let fields: Vec<_> = value.split(';').collect();
    if fields.len() != 5 {
        return None;
    }
    let rows = fields[0].parse::<usize>().ok()?;
    let cols = fields[1].parse::<usize>().ok()?;
    if !(1..=100).contains(&rows)
        || !(1..=20).contains(&cols)
        || !matches!(fields[2], "0" | "1")
        || !matches!(fields[3], "top" | "middle" | "bottom")
    {
        return None;
    }
    let color = fields[4];
    if color != "none"
        && !(color.len() == 7
            && color.starts_with('#')
            && color[1..].bytes().all(|ch| ch.is_ascii_hexdigit()))
    {
        return None;
    }
    Some((rows, cols, fields[2] == "1", fields[3], color))
}

fn trailing_marker(content: &str) -> Option<(usize, &str, &str)> {
    let prefix = "&lt;!-- infinite-editor:";
    let suffix = " --&gt;";
    if !content.ends_with(suffix) {
        return None;
    }
    let start = content.rfind(prefix)?;
    let value = &content[start + prefix.len()..content.len() - suffix.len()];
    let (kind, value) = value.split_once('=')?;
    Some((start, kind, value))
}

pub(super) fn render_table_format(html: &str) -> String {
    let mut output = String::with_capacity(html.len());
    let mut rest = html;
    while let Some(start) = rest.find("<table>") {
        output.push_str(&rest[..start]);
        let Some(length) = rest[start..].find("</table>").map(|length| length + 8) else {
            output.push_str(&rest[start..]);
            return output;
        };
        output.push_str(&format_table(&rest[start..start + length]));
        rest = &rest[start + length..];
    }
    output.push_str(rest);
    output
}

fn format_table(html: &str) -> String {
    let mut output = html.to_owned();
    let mut config = None;
    // Table metadata is only meaningful in the first cell's suffix.
    if let Some(first) = html.find("<th").or_else(|| html.find("<td")) {
        if let Some(open) = html[first..].find('>').map(|offset| first + offset + 1) {
            if let Some(end) = html[open..]
                .find("</th>")
                .or_else(|| html[open..].find("</td>"))
                .map(|offset| open + offset)
            {
                let mut content = &html[open..end];
                while let Some((start, kind, value)) = trailing_marker(content) {
                    if kind == "table" {
                        config = table_format(value);
                        if config.is_none() {
                            break;
                        }
                    } else if kind != "cell" || cell_format(value).is_none() {
                        break;
                    }
                    content = &content[..start];
                }
            }
        }
    }
    let mut cursor = 0;
    let mut row = 0;
    let mut last_row = None;
    while let Some(relative) = output[cursor..].find("<t") {
        let start = cursor + relative;
        let source_tag =
            if output[start..].starts_with("<td>") || output[start..].starts_with("<td ") {
                "td"
            } else if output[start..].starts_with("<th>") || output[start..].starts_with("<th ") {
                "th"
            } else {
                cursor = start + 2;
                continue;
            };
        let open = start + output[start..].find('>').unwrap();
        let close = format!("</{source_tag}>");
        let Some(end) = output[open + 1..]
            .find(&close)
            .map(|offset| open + 1 + offset)
        else {
            break;
        };
        let row_start = output[..start].rfind("<tr>");
        if row_start != last_row {
            if last_row.is_some() {
                row += 1;
            }
            last_row = row_start;
        }
        let mut content = output[open + 1..end].to_owned();
        let mut attrs = String::new();
        let mut style = String::new();
        while let Some((marker, kind, value)) = trailing_marker(&content) {
            if kind == "table" && table_format(value).is_some() {
                content.truncate(marker);
            } else if kind == "cell" {
                let Some((rows, cols, covered, vertical, color)) = cell_format(value) else {
                    break;
                };
                if rows > 1 {
                    attrs.push_str(&format!(" rowspan=\"{rows}\""));
                }
                if cols > 1 {
                    attrs.push_str(&format!(" colspan=\"{cols}\""));
                }
                if covered {
                    style.push_str("display:none;");
                    attrs.push_str(" data-table-covered=\"true\"");
                }
                if vertical != "top" {
                    style.push_str(&format!("vertical-align:{vertical};"));
                }
                if color != "none" {
                    style.push_str(&format!("background-color:{color};"));
                }
                content.truncate(marker);
            } else {
                break;
            }
        }
        if let Some(config) = &config {
            if config.borders != "all" {
                style.push_str("border-color:transparent;");
            }
            if config.banded && row % 2 == 1 && !style.contains("background-color:") {
                style.push_str("background-color:#f5f3f8;");
            }
        }
        let tag = if source_tag == "th" && config.as_ref().is_some_and(|config| !config.header) {
            "td"
        } else {
            source_tag
        };
        if !style.is_empty() {
            attrs.push_str(&format!(" style=\"{style}\""));
        }
        let original_attrs = &output[start + source_tag.len() + 1..open];
        let replacement = format!("<{tag}{original_attrs}{attrs}>{content}</{tag}>");
        output.replace_range(start..end + close.len(), &replacement);
        cursor = start + replacement.len();
    }
    if let Some(config) = config {
        let mut attrs =
            String::from(" style=\"width:100%;table-layout:fixed;border-collapse:collapse;");
        if config.borders == "outer" {
            attrs.push_str("border:1px solid #94a3b8;");
        }
        if config.borders == "none" {
            attrs.push_str("border:0;");
        }
        attrs.push('"');
        let columns = if config.widths.is_empty() {
            String::new()
        } else {
            format!(
                "<colgroup>{}</colgroup>",
                config
                    .widths
                    .iter()
                    .map(|width| format!("<col style=\"width:{width}%\">"))
                    .collect::<String>()
            )
        };
        output = output.replacen("<table>", &format!("<table{attrs}>{columns}"), 1);
        if !config.header {
            output = output
                .replace("<thead>", "<tbody>")
                .replace("</thead>", "</tbody>");
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use crate::engine::ParserGateway;
    #[test]
    fn table_format_survives_markdown_rendering() {
        let source = "| 合并<!-- infinite-editor:cell=2;2;0;middle;#eeddff --><!-- infinite-editor:table=0;outer;1;40,60 --> | <!-- infinite-editor:cell=1;1;1;top;none --> |\n| --- | --- |\n| <!-- infinite-editor:cell=1;1;1;top;none --> | <!-- infinite-editor:cell=1;1;1;top;none --> |";
        let html = ParserGateway::markdown_rs().render_html(source).unwrap();
        assert!(html.contains("rowspan=\"2\" colspan=\"2\""), "{html}");
        assert!(html.contains("width:40%"), "{html}");
        assert!(html.contains("background-color:#eeddff"), "{html}");
        assert!(!html.contains("<th"), "{html}");
        assert!(!html.contains("infinite-editor:"), "{html}");
    }
}
