use std::collections::{BTreeMap, HashSet};

use markdown::mdast::Node;
use serde::Deserialize;
use unicode_normalization::char::is_combining_mark;

use super::table_format::{size_mm, size_pt};
use super::{math_parse_options, ParseError};

const METADATA_PREFIX: &str = " <!-- infinite-editor:grid=";
const METADATA_SUFFIX: &str = " -->";
const MAX_CELLS: usize = 100_000;
const MAX_NESTING: usize = 32;
const ALIGNMENTS: [&str; 4] = ["left", "center", "right", "justify"];
const VALIGNMENTS: [&str; 3] = ["top", "middle", "bottom"];

#[derive(Default, Deserialize)]
#[serde(default, rename_all = "camelCase")]
struct Metadata {
    align: Vec<Option<String>>,
    widths: Vec<f64>,
    widths_mm: Vec<f64>,
    border_width_pt: Option<f64>,
    row_heights_mm: Vec<Option<f64>>,
    header: Option<bool>,
    borders: Option<String>,
    banded: bool,
    page_breaks: HashSet<usize>,
    cells: Vec<(usize, usize, Option<String>, String, Option<String>, bool)>,
    fold: bool,
    empty_rules: HashSet<usize>,
}

pub(super) struct GridTable {
    pub align: Vec<Option<String>>,
    pub widths: Vec<f64>,
    pub widths_mm: Vec<f64>,
    pub border_width_pt: Option<f64>,
    pub header: bool,
    pub header_rows: usize,
    pub borders: String,
    pub banded: bool,
    pub rows: Vec<GridRow>,
}

pub(super) struct GridRow {
    pub cells: Vec<GridCell>,
    pub page_break_before: bool,
    pub height_mm: Option<f64>,
}

pub(super) struct GridCell {
    pub column: usize,
    pub colspan: usize,
    pub rowspan: usize,
    pub header: bool,
    pub align: Option<String>,
    pub valign: String,
    pub fill: Option<String>,
    pub source: String,
    lines: Vec<String>,
}

// Keep ASCII lines borrowed. Only wide characters and combining marks need
// a display-column index, shared by all cell slices in that line.
struct Line<'a> {
    text: &'a str,
    display_offsets: Vec<usize>,
}

fn character_width(c: char) -> usize {
    if is_combining_mark(c) || c == '\u{200d}' {
        return 0;
    }
    if matches!(
        c as u32,
        0x1100..=0x115f | 0x2e80..=0xa4cf | 0xac00..=0xd7a3 | 0xf900..=0xfaff
            | 0xfe10..=0xfe6f | 0xff01..=0xff60 | 0xffe0..=0xffe6 | 0x1f000..=0x1faff
            | 0x20000..=0x3fffd
    ) {
        2
    } else {
        1
    }
}

impl<'a> Line<'a> {
    fn new(text: &'a str) -> Self {
        let mut display_offsets = Vec::new();
        if !text.is_ascii() {
            for (offset, c) in text.char_indices() {
                let width = character_width(c);
                if width > 0 || display_offsets.is_empty() {
                    display_offsets.push(offset);
                    if width == 2 {
                        display_offsets.push(offset);
                    }
                }
            }
            display_offsets.push(text.len());
        }
        Self {
            text,
            display_offsets,
        }
    }

    fn len(&self) -> usize {
        if self.display_offsets.is_empty() {
            self.text.len()
        } else {
            self.display_offsets.len() - 1
        }
    }

    fn byte(&self, column: usize) -> Option<u8> {
        if column >= self.len() {
            return None;
        }
        let offset = self.display_offsets.get(column).copied().unwrap_or(column);
        self.text.as_bytes().get(offset).copied()
    }

    fn slice(&self, from: usize, to: usize) -> &'a str {
        let start = self.display_offsets.get(from).copied().unwrap_or(from);
        let end = self.display_offsets.get(to).copied().unwrap_or(to);
        &self.text[start..end]
    }

    fn field(&self, from: usize, to: usize) -> &'a str {
        let value = self.slice(from + 1, to);
        value
            .strip_prefix(' ')
            .unwrap_or(value)
            .trim_end_matches(' ')
    }
}

#[derive(Clone, Copy)]
struct Border {
    from: usize,
    to: usize,
    header: bool,
    align: Option<&'static str>,
}

fn borders(line: &Line) -> Vec<Border> {
    let mut result = Vec::new();
    let mut from = 0;
    while from + 2 < line.len() {
        if line.byte(from) == Some(b'+') {
            let left = line.byte(from + 1) == Some(b':');
            let start = from + 1 + usize::from(left);
            if let Some(kind @ (b'=' | b'-')) = line.byte(start) {
                let mut end = start + 1;
                while line.byte(end) == Some(kind) {
                    end += 1;
                }
                let right = line.byte(end) == Some(b':');
                end += usize::from(right);
                if line.byte(end) == Some(b'+') {
                    result.push(Border {
                        from,
                        to: end,
                        header: kind == b'=',
                        align: match (left, right) {
                            (true, true) => Some("center"),
                            (true, false) => Some("left"),
                            (false, true) => Some("right"),
                            _ => None,
                        },
                    });
                    from = end;
                    continue;
                }
            }
        }
        from += 1;
    }
    result
}

fn unfold(lines: &mut Vec<String>, folded: bool) -> String {
    while lines.last().is_some_and(String::is_empty) {
        lines.pop();
    }
    if !folded {
        return lines.join("\n");
    }
    let mut source = String::new();
    let mut continued = true;
    for line in lines {
        if !continued {
            source.push('\n');
        }
        continued = line.ends_with('↪');
        let value = line.strip_suffix(['↪', '↵']).unwrap_or(line);
        let value = value.replace("↪↪", "↪").replace("↵↵", "↵");
        let mut chars = value.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '␛' {
                let decoded = match chars.peek() {
                    Some('p') => Some('|'),
                    Some('j') => Some('+'),
                    Some('e') => Some('␛'),
                    _ => None,
                };
                if let Some(decoded) = decoded {
                    chars.next();
                    source.push(decoded);
                    continue;
                }
            }
            source.push(c);
        }
    }
    source
}

fn color(value: &str) -> bool {
    value.len() == 7
        && value.starts_with('#')
        && value.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
}

impl GridTable {
    pub(super) fn read(source: &str) -> Option<Self> {
        let mut raw = source.lines();
        let opening = raw.next()?.trim();
        let (opening, metadata) = match opening.split_once(METADATA_PREFIX) {
            Some((rule, json)) => (
                rule,
                serde_json::from_str::<Metadata>(json.strip_suffix(METADATA_SUFFIX)?).ok()?,
            ),
            None => (opening, Metadata::default()),
        };
        if !opening.starts_with('+') || !opening.ends_with('+') {
            return None;
        }
        let lines: Vec<_> = std::iter::once(opening)
            .chain(raw.map(str::trim))
            .map(Line::new)
            .collect();
        let width = opening.len();
        if lines.len() < 3
            || width < 3
            || lines.last()?.byte(0) != Some(b'+')
            || lines.iter().any(|line| {
                line.len() != width
                    || !matches!(line.byte(0), Some(b'+' | b'|'))
                    || !matches!(line.byte(width - 1), Some(b'+' | b'|'))
            })
        {
            return None;
        }
        let mut stops = vec![0, width - 1];
        for line in &lines {
            if line.byte(0) == Some(b'+') || line.byte(width - 1) == Some(b'+') {
                for part in borders(line) {
                    stops.extend([part.from, part.to]);
                }
            }
        }
        stops.sort_unstable();
        stops.dedup();
        let separators: Vec<_> = lines
            .iter()
            .enumerate()
            .filter_map(|(index, line)| {
                let mut parts = borders(line);
                if line.byte(0) == Some(b'|') && line.byte(width - 1) == Some(b'|') {
                    parts.retain(|part| {
                        stops.binary_search(&part.from).is_ok()
                            && stops.binary_search(&part.to).is_ok()
                    });
                }
                (!parts.is_empty() || metadata.empty_rules.contains(&index))
                    .then_some((index, parts))
            })
            .collect();
        if separators.first()?.0 != 0 || separators.last()?.0 != lines.len() - 1 {
            return None;
        }
        let column_count = stops.len() - 1;
        let row_count = separators.len() - 1;
        if row_count.saturating_mul(column_count) > MAX_CELLS {
            return None;
        }
        let rules: Vec<Vec<_>> = separators
            .iter()
            .map(|(_, parts)| {
                let mut index = 0;
                stops
                    .windows(2)
                    .map(|stop| {
                        while parts.get(index).is_some_and(|part| part.to <= stop[0]) {
                            index += 1;
                        }
                        parts
                            .get(index)
                            .filter(|part| part.from <= stop[0] && part.to >= stop[1])
                    })
                    .collect()
            })
            .collect();
        if !rules.first()?.iter().all(Option::is_some) || !rules.last()?.iter().all(Option::is_some)
        {
            return None;
        }
        let header_rows = rules
            .iter()
            .enumerate()
            .skip(1)
            .find(|(_, rule)| rule.iter().all(|part| part.is_some_and(|part| part.header)))
            .map_or(0, |(index, _)| index);
        let align: Vec<_> = if metadata.align.len() == column_count {
            metadata
                .align
                .into_iter()
                .map(|value| value.filter(|value| ALIGNMENTS.contains(&value.as_str())))
                .collect()
        } else {
            stops
                .windows(2)
                .map(|stop| {
                    separators[header_rows]
                        .1
                        .iter()
                        .find(|part| part.from == stop[0] && part.to == stop[1])
                        .and_then(|part| part.align.map(str::to_owned))
                })
                .collect()
        };
        let widths = if metadata.widths.len() == column_count
            && metadata
                .widths
                .iter()
                .all(|value| value.is_finite() && *value > 0.0)
            && (metadata.widths.iter().sum::<f64>() - 100.0).abs() < 0.1
        {
            metadata.widths
        } else {
            Vec::new()
        };
        let mut table = Self {
            align,
            widths,
            widths_mm: if metadata.widths_mm.len() == column_count
                && metadata.widths_mm.iter().copied().all(size_mm)
            {
                metadata.widths_mm
            } else {
                Vec::new()
            },
            border_width_pt: metadata.border_width_pt.filter(|value| size_pt(*value)),
            header: metadata.header.unwrap_or(header_rows > 0),
            header_rows,
            borders: metadata
                .borders
                .filter(|value| matches!(value.as_str(), "none" | "outer"))
                .unwrap_or_else(|| "all".to_owned()),
            banded: metadata.banded,
            rows: Vec::with_capacity(row_count),
        };
        let overrides: BTreeMap<_, _> = metadata
            .cells
            .into_iter()
            .map(|(r, c, align, valign, fill, header)| {
                (
                    (r, c),
                    (
                        align.filter(|value| ALIGNMENTS.contains(&value.as_str())),
                        if VALIGNMENTS.contains(&valign.as_str()) {
                            valign
                        } else {
                            "top".to_owned()
                        },
                        fill.filter(|value| color(value)),
                        header,
                    ),
                )
            })
            .collect();
        let mut prior: Vec<(usize, usize)> = Vec::new();
        for r in 0..row_count {
            let first = separators[r].0 + 1;
            let rows = &lines[first..separators[r + 1].0];
            if rows.is_empty()
                || rows
                    .iter()
                    .any(|line| line.byte(0) != Some(b'|') || line.byte(width - 1) != Some(b'|'))
            {
                return None;
            }
            let rule = &rules[r];
            table.rows.push(GridRow {
                cells: Vec::new(),
                page_break_before: r > 0
                    && rule.iter().all(Option::is_some)
                    && metadata.page_breaks.contains(&r),
                height_mm: metadata
                    .row_heights_mm
                    .get(r)
                    .copied()
                    .flatten()
                    .filter(|height| size_mm(*height)),
            });
            let mut active = Vec::with_capacity(column_count);
            let mut c = 0;
            while c < column_count {
                let mut to = c + 1;
                while to < column_count
                    && !rows.iter().all(|line| line.byte(stops[to]) == Some(b'|'))
                {
                    to += 1;
                }
                let covered = rule[c].is_none();
                if rule[c..to].iter().any(|part| part.is_some() == covered) {
                    return None;
                }
                let position = if covered {
                    let position = *prior.get(c)?;
                    let cell = &mut table.rows[position.0].cells[position.1];
                    if cell.column != c || cell.colspan != to - c {
                        return None;
                    }
                    cell.rowspan += 1;
                    let between = lines[first - 1].field(stops[c], stops[to]);
                    if !between.is_empty() {
                        cell.lines.push(between.to_owned());
                    }
                    position
                } else {
                    let cells = &mut table.rows[r].cells;
                    let position = (r, cells.len());
                    let (align, valign, fill, header) =
                        overrides.get(&(r, c)).cloned().unwrap_or_else(|| {
                            (
                                table.align[c].clone(),
                                "top".to_owned(),
                                None,
                                r < header_rows,
                            )
                        });
                    cells.push(GridCell {
                        column: c,
                        colspan: to - c,
                        rowspan: 1,
                        header,
                        align,
                        valign,
                        fill,
                        lines: Vec::new(),
                        source: String::new(),
                    });
                    position
                };
                table.rows[position.0].cells[position.1].lines.extend(
                    rows.iter()
                        .map(|line| line.field(stops[c], stops[to]).to_owned()),
                );
                active.resize(to, position);
                c = to;
            }
            prior = active;
        }
        for cell in table.rows.iter_mut().flat_map(|row| &mut row.cells) {
            cell.source = unfold(&mut std::mem::take(&mut cell.lines), metadata.fold);
        }
        Some(table)
    }
}

pub(super) struct GridBlock {
    pub source: String,
    pub end: usize,
    pub table: GridTable,
}

pub(super) fn might_contain_grid(source: &str) -> bool {
    source.contains("+-") || source.contains("+:") || source.contains("+=")
}

pub(super) fn grids_in(root: &Node, source: &str) -> BTreeMap<usize, GridBlock> {
    fn visit(node: &Node, source: &str, output: &mut BTreeMap<usize, GridBlock>) {
        if matches!(node, Node::Paragraph(_) | Node::Table(_)) {
            let Some(position) = node.position() else {
                return;
            };
            let from = position.start.offset;
            let end = position.end.offset;
            let Some(raw) = source.get(from..end) else {
                return;
            };
            if !raw.starts_with('+') {
                return;
            }
            let line_start = source[..from].rfind('\n').map_or(0, |start| start + 1);
            let quotes = source[line_start..from]
                .bytes()
                .filter(|&byte| byte == b'>')
                .count();
            let raw = if quotes == 0 {
                std::borrow::Cow::Borrowed(raw)
            } else {
                std::borrow::Cow::Owned(
                    raw.lines()
                        .enumerate()
                        .map(|(index, mut line)| {
                            if index > 0 {
                                for _ in 0..quotes {
                                    let Some(rest) = line.trim_start().strip_prefix('>') else {
                                        break;
                                    };
                                    line = rest.strip_prefix(' ').unwrap_or(rest);
                                }
                            }
                            line
                        })
                        .collect::<Vec<_>>()
                        .join("\n"),
                )
            };
            if let Some(table) = GridTable::read(&raw) {
                output.insert(
                    from,
                    GridBlock {
                        source: raw.into_owned(),
                        end,
                        table,
                    },
                );
            }
            return;
        }
        if let Some(children) = node.children() {
            for child in children {
                visit(child, source, output);
            }
        }
    }
    let mut output = BTreeMap::new();
    if might_contain_grid(source) {
        visit(root, source, &mut output);
    }
    output
}

pub(super) fn note_ids(root: &Node, output: &mut HashSet<String>) {
    if let Node::FootnoteDefinition(note) = root {
        output.insert(note.identifier.clone());
    }
    if !matches!(root, Node::Paragraph(_) | Node::Table(_)) {
        if let Some(children) = root.children() {
            for child in children {
                note_ids(child, output);
            }
        }
    }
}

fn legacy_note_ids(node: &Node, output: &mut HashSet<String>) {
    if let Node::Html(html) = node {
        super::html_table::collect_source_notes(&html.value, output);
    }
    if !matches!(node, Node::Paragraph(_) | Node::Table(_)) {
        if let Some(children) = node.children() {
            for child in children {
                legacy_note_ids(child, output);
            }
        }
    }
}

pub(super) fn grid_note_ids(
    grids: &BTreeMap<usize, GridBlock>,
    output: &mut HashSet<String>,
    depth: usize,
) {
    if depth == MAX_NESTING {
        return;
    }
    for cell in grids
        .values()
        .flat_map(|block| &block.table.rows)
        .flat_map(|row| &row.cells)
    {
        if cell.source.contains("[^") && cell.source.contains("]:") {
            if let Ok(root) = markdown::to_mdast(&cell.source, &math_parse_options()) {
                note_ids(&root, output);
                grid_note_ids(&grids_in(&root, &cell.source), output, depth + 1);
            }
        }
    }
}

fn is_note_label(label: &str) -> bool {
    !label.is_empty()
        && label.len() <= 999
        && !label.contains(['[', ']', '\r', '\n'])
        && (!label.contains('\\')
            || super::document_html::escaped_footnote_identifier(label).is_some())
}

fn note_stubs<'a>(identifiers: impl Iterator<Item = &'a String>) -> String {
    use std::fmt::Write;
    let mut stubs = String::new();
    for id in identifiers.filter(|id| is_note_label(id)) {
        write!(stubs, "\n\n[^{id}]: note").unwrap();
    }
    stubs
}

pub(super) struct ParsedMarkdown {
    pub root: Node,
    pub grids: BTreeMap<usize, GridBlock>,
    pub notes: HashSet<String>,
}

pub(super) fn parse(
    source: &str,
    inherited: Option<&HashSet<String>>,
) -> Result<ParsedMarkdown, ParseError> {
    let parse = |input| {
        markdown::to_mdast(input, &math_parse_options()).map_err(|error| ParseError {
            message: error.to_string(),
        })
    };
    let mut root = parse(source)?;
    super::paper_block::coalesce(&mut root, source);
    let grids = grids_in(&root, source);
    let mut notes = HashSet::new();
    if source.contains("[^") || !grids.is_empty() || source.contains("data-footnote-definition") {
        note_ids(&root, &mut notes);
        let mut embedded = HashSet::new();
        grid_note_ids(&grids, &mut embedded, 0);
        if source.contains("data-footnote-definition") {
            legacy_note_ids(&root, &mut embedded);
        }
        if !embedded.is_empty() || inherited.is_some_and(|notes| !notes.is_empty()) {
            let mut missing = HashSet::new();
            for candidate in source.split("[^").skip(1) {
                let Some((label, _)) = candidate.split_once(']') else {
                    continue;
                };
                if !is_note_label(label) {
                    continue;
                }
                let id = label
                    .split_ascii_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .to_lowercase()
                    .to_uppercase()
                    .to_lowercase();
                if !notes.contains(&id)
                    && (embedded.contains(&id)
                        || inherited.is_some_and(|notes| notes.contains(&id)))
                {
                    missing.insert(id);
                }
            }
            if !missing.is_empty() {
                let mut augmented = String::with_capacity(source.len() + missing.len() * 24);
                augmented.push_str(source);
                augmented.push_str(&note_stubs(missing.iter()));
                root = parse(&augmented)?;
                super::paper_block::coalesce(&mut root, source);
                if let Some(children) = root.children_mut() {
                    children.retain(|node| {
                        node.position()
                            .is_some_and(|position| position.start.offset < source.len())
                    });
                }
            }
        }
        notes.extend(embedded);
    }
    Ok(ParsedMarkdown { root, grids, notes })
}
