#[derive(Default)]
struct TableFormat {
    header: bool,
    borders: String,
    banded: bool,
    widths: Vec<f64>,
    widths_mm: Vec<f64>,
    border_width_pt: Option<f64>,
}

pub(super) fn size_mm(value: f64) -> bool {
    (0.1..=1000.0).contains(&value)
}
pub(super) fn size_pt(value: f64) -> bool {
    (0.1..=20.0).contains(&value)
}

fn table_format(value: &str) -> Option<TableFormat> {
    let fields: Vec<_> = value.split(';').collect();
    if !matches!(fields.len(), 4 | 6)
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
    let widths_mm = match fields.get(4) {
        Some(field) if !field.is_empty() => {
            let values = field
                .split(',')
                .map(str::parse::<f64>)
                .collect::<Result<Vec<_>, _>>()
                .ok()?;
            if !values.iter().copied().all(size_mm) {
                return None;
            }
            values
        }
        _ => Vec::new(),
    };
    let border_width_pt = fields
        .get(5)
        .and_then(|field| field.parse::<f64>().ok())
        .filter(|value| size_pt(*value));
    Some(TableFormat {
        header: fields[0] == "1",
        borders: fields[1].into(),
        banded: fields[2] == "1",
        widths,
        widths_mm,
        border_width_pt,
    })
}

pub(super) fn write_dimension_style(
    output: &mut String,
    widths: &[f64],
    border_width_pt: Option<f64>,
) {
    use std::fmt::Write;
    if widths.is_empty() && border_width_pt.is_none() {
        return;
    }
    output.push_str(r#" style=""#);
    if !widths.is_empty() {
        write!(output, "width:{}mm;", widths.iter().sum::<f64>()).unwrap();
    }
    if let Some(width) = border_width_pt {
        write!(output, "--infinite-table-border-width:{width}pt;").unwrap();
    }
    output.push('"');
}

pub(super) fn write_columns(output: &mut String, widths: &[f64], widths_mm: &[f64]) {
    use std::fmt::Write;
    let (values, unit) = if widths_mm.is_empty() {
        (widths, "%")
    } else {
        (widths_mm, "mm")
    };
    if values.is_empty() {
        return;
    }
    output.push_str("<colgroup>");
    for width in values {
        write!(output, r#"<col style="width:{width}{unit}">"#).unwrap();
    }
    output.push_str("</colgroup>");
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
        format_table(&rest[start..start + length], &mut output);
        rest = &rest[start + length..];
    }
    output.push_str(rest);
    output
}

struct Cell<'a> {
    tag: &'a str,
    attributes: &'a str,
    content: &'a str,
    from: usize,
    to: usize,
}

fn first_cell(row: &str) -> Option<Cell<'_>> {
    let mut cursor = 0;
    while let Some(relative) = row[cursor..].find("<t") {
        let from = cursor + relative;
        let tag = &row[from + 1..];
        let name = if tag.starts_with("td>") || tag.starts_with("td ") {
            "td"
        } else if tag.starts_with("th>") || tag.starts_with("th ") {
            "th"
        } else {
            cursor = from + 2;
            continue;
        };
        let open = from + row[from..].find('>')?;
        let close = if name == "td" { "</td>" } else { "</th>" };
        let end = open + 1 + row[open + 1..].find(close)?;
        return Some(Cell {
            tag: name,
            attributes: &row[from + 3..open],
            content: &row[open + 1..end],
            from,
            to: end + close.len(),
        });
    }
    None
}

fn write_section(output: &mut String, markup: &str, header: bool) {
    if header {
        output.push_str(markup);
    } else if let Some((before, after)) = markup.split_once("<thead>") {
        output.push_str(before);
        output.push_str("<tbody>");
        output.push_str(after);
    } else if let Some((before, after)) = markup.split_once("</thead>") {
        output.push_str(before);
        if let Some(body) = after.trim_start().strip_prefix("<tbody>") {
            output.push_str(body);
        } else {
            output.push_str("</tbody>");
            output.push_str(after);
        }
    } else {
        output.push_str(markup);
    }
}

fn format_table(html: &str, output: &mut String) {
    use std::fmt::Write as _;
    if !html.contains("&lt;!-- infinite-editor:") {
        output.push_str(html);
        return;
    }
    let Some(mut rest) = html.strip_prefix("<table>") else {
        output.push_str(html);
        return;
    };
    let config = rest
        .split_once("<tr>")
        .and_then(|(_, row)| first_cell(row))
        .and_then(|cell| {
            let mut content = cell.content;
            while let Some((start, kind, value)) = trailing_marker(content) {
                match kind {
                    "table" => return table_format(value),
                    "row-height-mm" if value.parse::<f64>().is_ok_and(size_mm) => {}
                    "row-page-break" if value == "1" => {}
                    "cell" if cell_format(value).is_some() => {}
                    "align" if matches!(value, "left" | "center" | "right" | "justify") => {}
                    _ => break,
                }
                content = &content[..start];
            }
            None
        });

    let widths_mm = config
        .as_ref()
        .map_or(&[][..], |config| config.widths_mm.as_slice());
    let mut cell_count = 0;
    if !widths_mm.is_empty() {
        if let Some((_, row)) = rest.split_once("<tr>") {
            let mut row = row.split_once("</tr>").map_or(row, |(row, _)| row);
            while let Some(cell) = first_cell(row) {
                cell_count += 1;
                row = &row[cell.to..];
            }
        }
    }
    let widths_mm = if widths_mm.len() == cell_count {
        widths_mm
    } else {
        &[]
    };
    output.push_str("<table");
    if let Some(config) = &config {
        write!(
            output,
            r#" class="infinite-editor-table infinite-table-borders-{}""#,
            config.borders
        )
        .unwrap();
        write_dimension_style(output, widths_mm, config.border_width_pt);
    }
    output.push('>');
    if let Some(config) = &config {
        write_columns(output, &config.widths, widths_mm);
    }

    let header = config.as_ref().is_none_or(|config| config.header);
    let mut row_index = 0;
    while let Some((before, after_open)) = rest.split_once("<tr>") {
        write_section(output, before, header);
        let Some((mut row, remaining)) = after_open.split_once("</tr>") else {
            output.push_str("<tr>");
            output.push_str(after_open);
            return;
        };
        let mut page_break = false;
        let mut height_mm = None;
        if let Some(cell) = first_cell(row) {
            let mut content = cell.content;
            while let Some((start, kind, value)) = trailing_marker(content) {
                if kind == "row-page-break" && value == "1" {
                    page_break = true;
                }
                if kind == "row-height-mm" {
                    height_mm = value.parse::<f64>().ok().filter(|height| size_mm(*height));
                }
                content = &content[..start];
            }
        }
        output.push_str("<tr");
        if page_break && row_index > 0 {
            output.push_str(r#" data-table-page-break-before="true""#);
        }
        if let Some(height) = height_mm {
            write!(output, r#" style="height:{height}mm""#).unwrap();
        }
        output.push('>');
        let mut column = 0;
        while let Some(cell) = first_cell(row) {
            output.push_str(&row[..cell.from]);
            let tag = if header { cell.tag } else { "td" };
            write!(output, "<{tag}{}", cell.attributes).unwrap();
            let mut content = cell.content;
            let mut style = String::new();
            while let Some((start, kind, value)) = trailing_marker(content) {
                match kind {
                    "table" if table_format(value).is_some() => {}
                    "row-page-break" if column == 0 && value == "1" => {}
                    "row-height-mm" if column == 0 && value.parse::<f64>().is_ok_and(size_mm) => {}
                    "cell" => {
                        let Some((rows, cols, covered, vertical, color)) = cell_format(value)
                        else {
                            break;
                        };
                        if rows > 1 {
                            write!(output, r#" rowspan="{rows}""#).unwrap();
                        }
                        if cols > 1 {
                            write!(output, r#" colspan="{cols}""#).unwrap();
                        }
                        if covered {
                            style.push_str("display:none;");
                            output.push_str(r#" data-table-covered="true""#);
                        }
                        if vertical != "top" {
                            write!(style, "vertical-align:{vertical};").unwrap();
                        }
                        if color != "none" {
                            write!(style, "background-color:{color};").unwrap();
                        }
                    }
                    _ => break,
                }
                content = &content[..start];
            }
            if config.as_ref().is_some_and(|config| config.banded)
                && row_index % 2 == 1
                && !style.contains("background-color:")
            {
                style.push_str("background-color:#f5f3f8;");
            }
            if !style.is_empty() {
                write!(output, r#" style="{style}""#).unwrap();
            }
            write!(output, ">{content}</{tag}>").unwrap();
            row = &row[cell.to..];
            column += 1;
        }
        output.push_str(row);
        output.push_str("</tr>");
        row_index += 1;
        rest = remaining;
    }
    write_section(output, rest, header);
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

    #[test]
    fn pipe_metadata_carries_absolute_dimensions_after_simplification() {
        let source = "| A<!-- infinite-editor:table=0;all;0;;25,45;1.25 --><!-- infinite-editor:row-height-mm=11 --> | B |\n| --- | --- |\n| C<!-- infinite-editor:row-height-mm=15 --><!-- infinite-editor:row-page-break=1 --> | D |";
        let html = ParserGateway::markdown_rs().render_html(source).unwrap();
        assert!(
            html.contains("width:70mm;--infinite-table-border-width:1.25pt;"),
            "{html}"
        );
        assert!(html.contains("<col style=\"width:45mm\">"), "{html}");
        assert!(html.contains("<tr style=\"height:11mm\">"), "{html}");
        assert!(
            html.contains("<tr data-table-page-break-before=\"true\" style=\"height:15mm\">"),
            "{html}"
        );
        assert!(!html.contains("infinite-editor:"), "{html}");
    }
}
