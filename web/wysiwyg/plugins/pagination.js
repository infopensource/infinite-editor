import { pageMetrics, pageGeometry, readPageFurniture, renderPageFurniture } from "../../page_furniture.js";
import { columnLayout } from "./columns.js";
import { MeasurementWorkspace } from "../measurement_snapshot.js";
import { workBudget, checkCancelled, yieldToInput, cancellable } from "../work_scheduler.js";
import { mathRenderingSettled } from "../math_render_queue.js";
import { Plugin, PluginKey } from "prosemirror-state";
import { DocumentScheduler } from "../../document_scheduler.js";
import { Decoration, DecorationSet } from "prosemirror-view";
import { defaultNoteKind, formatFootnotes, FOOTNOTE_GAP, footnoteSourceSpacers, noteKind, planNotePages, referenceLine } from "../../notes.js";
import { tableRowGroups } from "../../table_layout.js";
import { flushNativeSelection, scrollSelectionIntoView } from "./selection.js";

export const paginationKey = new PluginKey("infinite-pagination");

const PAGE_GAP_PX = 20;
const metricsByView = new WeakMap();
export const getPaginationMetrics = view => metricsByView.get(view);

export function pageStatusAtPosition(boundaries, position) {
  let low = 0;
  let high = boundaries.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (boundaries[middle].position <= position) low = middle + 1;
    else high = middle;
  }
  return { current: low + 1, total: boundaries.length + 1 };
}

function normalizedBoundary(boundary) {
  return typeof boundary === "number"
    ? { position: boundary, height: null, kind: "automatic" }
    : {
      position: boundary.position,
      height: boundary.height ?? null,
      kind: boundary.kind ?? "automatic",
      placement: boundary.placement ?? "block",
      columns: boundary.columns ?? null,
      peers: boundary.peers ?? [],
      noteReserve: boundary.noteReserve ?? false,
      pageIndex: boundary.pageIndex ?? null,
    };
}

function sameBoundary(left, right) {
  return left.position === right.position
    && left.kind === right.kind
    && left.placement === right.placement
    && left.columns === right.columns
    && left.noteReserve === right.noteReserve
    && left.pageIndex === right.pageIndex
    && JSON.stringify(left.peers) === JSON.stringify(right.peers)
    && (
      left.height === right.height
      || (Number.isFinite(left.height)
        && Number.isFinite(right.height)
        && Math.abs(left.height - right.height) < 0.5)
    );
}

function pageGap(boundary) {
  const gap = document.createElement(boundary.placement === "row" ? "tr" : "span");
  gap.className = "infinite-pm-page-gap";
  gap.contentEditable = "false";
  gap.setAttribute("aria-hidden", "true");
  gap.dataset.position = String(boundary.position);
  if (boundary.secondary) gap.dataset.secondary = "true";
  gap.dataset.paginationKind = boundary.kind;
  if (boundary.noteReserve) {
    gap.dataset.noteReserve = "true";
    gap.dataset.pageIndex = String(boundary.pageIndex);
  }
  if (Number.isFinite(boundary.height)) gap.style.height = `${boundary.height}px`;
  if (boundary.placement === "row") {
    gap.classList.add("infinite-pm-table-gap");
    const cell = document.createElement("td");
    cell.colSpan = boundary.columns || 1;
    const spacer = document.createElement("span");
    spacer.style.display = "block";
    spacer.style.height = gap.style.height;
    cell.appendChild(spacer);
    gap.appendChild(cell);
  }
  return gap;
}

function validBoundaryPosition(doc, position, placement) {
  if (position < 0 || position > doc.content.size) return false;
  const parent = doc.resolve(position).parent.type.name;
  return placement === "row"
    ? parent === "table"
    : parent !== "table" && parent !== "table_row";
}

function decorationSet(documentNode, boundaries, notes = [], hiddenSources = []) {
  const decorations = boundaries.flatMap((boundary) => [boundary, ...(boundary.peers ?? []).map(peer => ({ ...boundary, ...peer, peers: [], secondary: true }))]).map((boundary) => (
    Decoration.widget(boundary.position, () => pageGap(boundary), {
      kind: "page-gap",
      key: `page-gap-${boundary.kind}-${boundary.position}-${boundary.height ?? "auto"}-${boundary.placement}-${boundary.columns}-${boundary.noteReserve}-${boundary.pageIndex}`,
      side: -1,
    })
  ));
  for (const note of notes) {
    decorations.push(Decoration.node(note.position, note.endPosition, {
      "data-note-kind": "footnote",
      ...(note.first ? { "data-note-first": "true" } : {}),
      style: `position:absolute;left:0;top:${note.top}px;width:100%;margin:0;`,
    }, { kind: "footnote" }));
    // A continued note's block boxes span the blank space between pages.
    // Let those boxes pass clicks through to body text, while inline fragments
    // and actual atoms remain editable at their physical locations.
    documentNode.nodeAt(note.position)?.descendants((node, offset) => {
      const position = note.position + 1 + offset;
      const attributes = { class: "infinite-footnote-hit-target" };
      if (node.isText) {
        decorations.push(Decoration.inline(position, position + node.nodeSize, attributes));
      } else if (node.isAtom || (node.isTextblock && node.content.size === 0)) {
        decorations.push(Decoration.node(position, position + node.nodeSize, attributes));
        return false;
      }
    });
    for (const gap of note.gaps) {
      decorations.push(Decoration.widget(gap.position, () => {
        const element = document.createElement("span");
        element.className = "infinite-note-continuation-gap";
        element.contentEditable = "false";
        element.style.cssText = `display:block;height:${gap.height}px;pointer-events:none;`;
        return element;
      }, { key: `note-gap-${note.position}-${gap.position}-${gap.height}`, side: -1 }));
    }
  }
  for (const source of hiddenSources) {
    decorations.push(Decoration.node(source.position, source.endPosition, {
      "data-note-source-hidden": "true", "aria-hidden": "true", contenteditable: "false",
    }, { kind: "hidden-source" }));
  }
  return DecorationSet.create(documentNode, decorations);
}

export function setPaginationBoundaries(view, boundaries, notes = [], hiddenSources = []) {
  const documentNode = view.state.doc;
  flushNativeSelection(view);
  // If the observer also picked up an edit, these measurements are obsolete.
  if (view.state.doc !== documentNode) return false;
  const normalized = boundaries.map(normalizedBoundary);
  const state = paginationKey.getState(view.state);
  const current = state?.positions ?? [];
  if (
    !state?.dirty
    && current.length === normalized.length
    && current.every((value, index) => sameBoundary(value, normalized[index]))
    && JSON.stringify(state?.notes ?? []) === JSON.stringify(notes)
    && JSON.stringify(state?.hiddenSources ?? []) === JSON.stringify(hiddenSources)
  ) {
    return false;
  }
  view.dispatch(view.state.tr
    .setMeta(paginationKey, { boundaries: normalized, notes, hiddenSources })
    .setMeta("addToHistory", false));
  return true;
}

export function calculatePaginationLayout(blocks, contentHeight, pageChromeHeight) {
  if (contentHeight <= 0) return { boundaries: [], tailHeight: 0 };
  if (blocks.length === 0) return { boundaries: [], tailHeight: contentHeight };
  const boundaries = [];
  let pageTop = blocks[0].top;
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index];
    const manual = block.pageBreakBefore;
    if (
      index > 0
      && !block.forcePageBreakAfter
      && (manual || block.bottom - pageTop > contentHeight)
    ) {
      const usedHeight = Math.max(0, block.top - pageTop);
      const height = Math.max(0, contentHeight - usedHeight) + pageChromeHeight;
      boundaries.push({
        position: manual?.position ?? (block.resolvePosition ? block.resolvePosition() : block.position),
        height,
        kind: manual ? "explicit" : "automatic",
        ...(manual ? { placement: "row", columns: manual.columns }
          : block.placement ? { placement: block.placement, columns: block.columns } : {}),
        ...(!manual && block.resolvePeers ? { peers: block.resolvePeers(height) } : {}),
      });
      pageTop = block.top;
    }
    if (block.forcePageBreakAfter) {
      const nextTop = blocks[index + 1]?.top ?? block.bottom;
      const usedHeight = Math.max(0, nextTop - pageTop);
      boundaries.push({
        position: block.endPosition,
        height: Math.max(0, contentHeight - usedHeight) + pageChromeHeight,
        kind: "explicit",
      });
      pageTop = nextTop;
    }
  }
  const finalPageUsedHeight = Math.max(0, blocks.at(-1).bottom - pageTop);
  return {
    boundaries,
    tailHeight: Math.max(0, contentHeight - finalPageUsedHeight),
  };
}

export function calculatePaginationBoundaries(blocks, contentHeight, pageChromeHeight) {
  return calculatePaginationLayout(blocks, contentHeight, pageChromeHeight).boundaries;
}

function millimetersToPixels(value) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed * 96 / 25.4 : 0;
}

async function textblockLines(view, dom, node, offset, viewTop, checkpoint) {
  const blockTop = dom.getBoundingClientRect().top;
  const fragments = [];
  const lineHeight = Number.parseFloat(getComputedStyle(dom).lineHeight) || 0;
  const range = document.createRange();
  const add = (position, rect, search = null) => {
    const leading = Math.max(0, lineHeight - rect.height) / 2;
    fragments.push({ position, top: rect.top - leading - viewTop, bottom: rect.bottom + leading - viewTop, search });
  };
  const walker = document.createTreeWalker(dom, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(candidate) {
      if (candidate.nodeType === Node.ELEMENT_NODE) {
        return candidate.matches('.infinite-pm-page-gap, .infinite-math, [contenteditable="false"]')
          ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let text;
  while ((text = walker.nextNode())) {
    if (!text.length) continue;
    const position = view.posAtDOM(text, 0);
    range.selectNodeContents(text);
    const rects = [...range.getClientRects()].filter(rect => rect.height > 0);
    let previousTop = -Infinity;
    for (const rect of rects) {
      if (Math.abs(rect.top - previousTop) < 1) continue;
      // Keep a line descriptor. Character offsets are needed only at actual
      // page boundaries, not at every line in the entire document.
      const search = previousTop === -Infinity ? null : {
        from: position - offset, length: text.length, top: rect.top - blockTop,
      };
      add(position, rect, search);
      previousTop = rect.top;
    }
    await checkpoint();
  }
  node.forEach((child, childOffset) => {
    if (child.isText) return;
    const position = offset + 1 + childOffset;
    const atom = view.nodeDOM(position);
    if (!atom) return;
    range.selectNode(atom);
    const rect = [...range.getClientRects()].find(rect => rect.height > 0);
    if (rect) add(position, rect);
  });
  fragments.sort((left, right) => left.position - right.position);
  const lines = [];
  for (const fragment of fragments) {
    const last = lines.at(-1);
    if (last && fragment.top < last.bottom - 1 && fragment.bottom > last.top + 1) {
      last.top = Math.min(last.top, fragment.top);
      last.bottom = Math.max(last.bottom, fragment.bottom);
    } else lines.push(fragment);
  }
  return lines;
}

function resolveLinePosition(view, offset, search, top) {
  if (search.resolved !== undefined) return offset + search.resolved;
  const range = document.createRange();
  let low = offset + search.from;
  let high = low + search.length - 1;
  let best = low;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const start = view.domAtPos(middle, 1);
    const end = view.domAtPos(middle + 1, -1);
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    const rect = range.getClientRects()[0];
    if (rect && rect.top >= top + search.top - 1) {
      best = middle;
      high = middle - 1;
    } else low = middle + 1;
  }
  const character = view.state.doc.textBetween(best, best + 1);
  const resolved = /[\uDC00-\uDFFF]/u.test(character) ? best - 1 : best;
  search.resolved = resolved - offset;
  return resolved;
}

async function measuredLayout(liveView, measurementCache, signal, workspace, metrics) {
  const defaultKind = defaultNoteKind(liveView.dom);
  const surface = liveView.dom.closest(".infinite-pm-surface");
  const page = liveView.dom.closest(".infinite-pm-page");
  if (!surface?.classList.contains("paged") || !page) {
    return { boundaries: [], tailHeight: 0 };
  }
  const style = getComputedStyle(page);
  const pageHeight = millimetersToPixels(style.getPropertyValue("--page-height"));
  const paddingTop = millimetersToPixels(style.getPropertyValue("--page-padding-top"));
  const paddingBottom = millimetersToPixels(style.getPropertyValue("--page-padding-bottom"));
  const contentHeight = pageHeight - paddingTop - paddingBottom;
  if (contentHeight <= 0) return { boundaries: [], tailHeight: 0 };

  const view = await workspace.snapshot(signal);
  const checkpoint = workBudget(signal, 6, 128, elapsed => { metrics.maxMeasureSliceMs = Math.max(metrics.maxMeasureSliceMs, elapsed); });
  const blocks = [];
  try {
    if (surface.classList.contains("paper-theme-newspaper") && getComputedStyle(view.dom).columnCount === "2") {
      return await columnLayout(view, contentHeight, paddingTop + paddingBottom + PAGE_GAP_PX, checkpoint);
    }
    formatFootnotes(view.dom, defaultKind);
    const definitions = new Map();
    const referenced = new Set();
    const footnotePositions = new Set();
    const hiddenSources = [];
    view.state.doc.descendants((node, position) => {
      if (node.type.name === "footnote_definition") {
        if (noteKind(node.attrs.identifier, defaultKind) === "footnote") {
          definitions.set(node.attrs.identifier, { id: node.attrs.identifier, position, endPosition: position + node.nodeSize, node, dom: view.nodeDOM(position) });
          footnotePositions.add(position);
        }
        return false;
      }
      if (node.type.name === "footnote_reference") referenced.add(node.attrs.identifier);
    });
    // Orphan definitions remain available to reuse, but have no page placement.
    for (const [id, note] of definitions) {
      if (!referenced.has(id)) {
        hiddenSources.push({ position: note.position, endPosition: note.endPosition, kind: 'definition' });
        definitions.delete(id);
        continue;
      }
      Object.assign(note.dom.style, { position: "absolute", top: "0", left: "0", width: "100%", margin: "0" });
    }
    // A reused measurement view may have changed default or lost a reference.
    view.state.doc.descendants((node, position) => {
      if (node.type.name !== "footnote_definition") return;
      if (definitions.get(node.attrs.identifier)?.position !== position) view.nodeDOM(position).removeAttribute("style");
      return false;
    });
    const sourceBlocks = [];
    view.state.doc.forEach((node, position) => sourceBlocks.push({ node, position, endPosition: position + node.nodeSize }));
    for (const block of footnoteSourceSpacers(sourceBlocks, block => footnotePositions.has(block.position),
      block => block.node.type.name === 'paragraph' && !block.node.content.size && !block.node.attrs.textAlign && !block.node.attrs.indent)) {
      hiddenSources.push({ position: block.position, endPosition: block.endPosition, kind: 'spacer' });
    }
    // The reusable measurement view must shed hidden markers from the last
    // layout before marking the current source-only blocks.
    for (const dom of view.dom.querySelectorAll('[data-note-source-hidden]')) dom.removeAttribute('data-note-source-hidden');
    const hiddenPositions = new Set(hiddenSources.map(source => source.position));
    for (const position of hiddenPositions) view.nodeDOM(position)?.setAttribute('data-note-source-hidden', 'true');
    const viewTop = view.dom.getBoundingClientRect().top;
    let measuringNote = null;
    const visitTable = async (table, offset, dom) => {
      const rows = [...dom.rows];
      let position = offset + 1;
      for (const { from, to, pageBreakBefore } of tableRowGroups(rows)) {
        await checkpoint();
        const start = position;
        const top = rows[from].getBoundingClientRect().top - viewTop;
        const bottom = rows[to - 1].getBoundingClientRect().bottom - viewTop;
        const cells = [];
        const tall = bottom - top > contentHeight;
        for (let r = from; r < to; r++) {
          const row = table.child(r);
          if (tall) {
            let cellOffset = position + 1;
            for (let c = 0; c < row.childCount; c++) {
              const cell = row.child(c);
              const start = blocks.length;
              await visit(cell, cellOffset);
              const measured = blocks.splice(start);
              if (measured.length) cells.push(measured);
              cellOffset += cell.nodeSize;
            }
          }
          position += row.nodeSize;
        }
        const columns = table.child(from).childCount;
        const manual = pageBreakBefore && { position: start, columns };
        const block = { position: start, endPosition: position, top, bottom, placement: "row", columns, pageBreakBefore: manual };
        if (!cells.length) {
          blocks.push(block);
          continue;
        }
        // Measure each cell independently, then paginate shared horizontal bands.
        // Every continuing cell receives a spacer at the same physical break.
        const lines = cells.flat().sort((a, b) => a.top - b.top);
        const bands = [];
        for (const line of lines) {
          const last = bands.at(-1);
          if (last && line.top < last.bottom - 1) last.bottom = Math.max(last.bottom, line.bottom);
          else bands.push({ ...line });
        }
        const cursors = cells.map(() => 0);
        for (const band of bands) {
          await checkpoint();
          const continuing = cells.map((lines, index) => {
            while (cursors[index] < lines.length && lines[cursors[index]].top < band.top - 1) cursors[index]++;
            return lines[cursors[index]];
          }).filter(Boolean);
          const first = continuing[0];
          if (!first) continue;
          band.position = first.position;
          band.resolvePosition = first.resolvePosition;
          band.resolvePeers = height => continuing.slice(1).map(line => ({
            position: line.resolvePosition ? line.resolvePosition() : line.position,
            height,
          }));
        }
        if (bands.length) {
          bands[0].top = block.top;
          bands[0].pageBreakBefore = manual;
          bands.at(-1).bottom = Math.max(bands.at(-1).bottom, block.bottom);
          blocks.push(...bands);
        }
      }
    };
    const visit = async (node, offset) => {
      await checkpoint();
      if (node.type.name === "link_definition" || node.attrs.covered) return;
      if (hiddenPositions.has(offset)) return;
      if (node.type.name === "footnote_definition" && definitions.get(node.attrs.identifier)?.position === offset && measuringNote !== node) return;
      const dom = view.nodeDOM(offset);
      if (!(dom instanceof HTMLElement)) return;
      if (node.type.name === "table") {
        await visitTable(node, offset, dom);
        return;
      }
      const bounds = dom.getBoundingClientRect();
      const block = {
        position: offset,
        endPosition: offset + node.nodeSize,
        top: bounds.top - viewTop,
        bottom: bounds.bottom - viewTop,
        forcePageBreakAfter: node.type.name === "page_break",
      };
      if (!measuringNote && node.type.name === "author" && bounds.height <= contentHeight / 2) {
        blocks.push(block);
        return;
      }
      if (node.isTextblock && node.content.size > 0) {
        const textStyle = getComputedStyle(dom);
        const key = [bounds.width, textStyle.font, textStyle.lineHeight,
          textStyle.letterSpacing, textStyle.whiteSpace, textStyle.wordBreak,
          ...Array.from(dom.querySelectorAll("[data-footnote-reference]"), ref => ref.textContent)].join("|");
        const cached = measurementCache.get(node);
        let lines;
        if (cached?.key === key) {
          lines = cached.lines.map(line => ({
            position: offset + line.position,
            top: block.top + line.top,
            bottom: block.top + line.bottom,
            search: line.search,
          }));
        } else {
          lines = await textblockLines(view, dom, node, offset, viewTop, checkpoint);
          measurementCache.set(node, { key, lines: lines.map(line => ({
            position: line.position - offset,
            top: line.top - block.top,
            bottom: line.bottom - block.top,
            search: line.search,
          })) });
        }
        if (lines.length) {
          for (const line of lines) {
            if (line.search) line.resolvePosition = () => resolveLinePosition(view, offset, line.search, bounds.top);
          }
          lines[0].resolvePosition = null;
          lines[0].position = offset;
          lines[0].top = block.top;
          if (!dom.matches("td, th")) lines.at(-1).bottom = Math.max(lines.at(-1).bottom, block.bottom);
          blocks.push(...lines);
        } else blocks.push(block);
      } else if (!node.isLeaf && node.type.name !== "page_break") {
        let childOffset = 0;
        for (let index = 0; index < node.childCount; index++) {
          const child = node.child(index);
          await visit(child, offset + 1 + childOffset);
          childOffset += child.nodeSize;
        }
      } else blocks.push(block);
    };
    let offset = 0;
    for (let index = 0; index < view.state.doc.childCount; index++) {
      const node = view.state.doc.child(index);
      if (!(node.type.name === "footnote_definition" && definitions.has(node.attrs.identifier))) await visit(node, offset);
      offset += node.nodeSize;
    }
    checkCancelled(signal);
    const chrome = paddingBottom + PAGE_GAP_PX + paddingTop;
    if (!definitions.size) return { ...calculatePaginationLayout(blocks, contentHeight, chrome), hiddenSources };
    // Assign a reference by its actual rendered line, including references in
    // table cells. Source-order positions alone do not describe table bands.
    for (const element of view.dom.querySelectorAll("[data-footnote-reference]")) {
      if (element.closest("[data-footnote-definition]")) continue;
      const id = element.dataset.footnoteReference;
      if (!definitions.has(id)) continue;
      const block = referenceLine(blocks, element, viewTop);
      if (block) (block.notes ??= []).push(id);
    }
    for (const note of definitions.values()) {
      const start = blocks.length;
      measuringNote = note.node;
      await visit(note.node, note.position);
      measuringNote = null;
      const lines = blocks.splice(start);
      const top = note.dom.getBoundingClientRect().top - viewTop;
      const bottom = note.dom.getBoundingClientRect().bottom - viewTop;
      let previous = top;
      note.units = lines.map((line, index) => {
        const end = index === lines.length - 1 ? Math.max(line.bottom, bottom) : line.bottom;
        const unit = { ...line, height: Math.max(0, end - previous) };
        previous = end;
        return unit;
      });
      if (!note.units.length) note.units = [{ position: note.position + 1, height: bottom - top }];
    }
    // Leave room for glyph descenders and rounding at continuation gaps.
    const pages = planNotePages(blocks, definitions, contentHeight - 3, { gap: FOOTNOTE_GAP });
    const boundaries = [];
    const notes = new Map();
    for (let index = 0; index < pages.length; index++) {
      const page = pages[index];
      for (const segment of page.segments) {
        const note = segment.note;
        const y = index * (contentHeight + chrome) + segment.top;
        const placement = notes.get(note.id);
        if (!placement) notes.set(note.id, { first: segment === page.segments[0], position: note.position, endPosition: note.endPosition, top: y, page: index + 1, gaps: [], end: y + segment.height });
        else {
          const unit = note.units[segment.from];
          placement.gaps.push({ position: unit.resolvePosition ? unit.resolvePosition() : unit.position, height: Math.max(0, y - placement.end), page: index + 1 });
          placement.end = y + segment.height;
        }
      }
      if (index === pages.length - 1) continue;
      const next = blocks[page.end];
      const previous = blocks[page.end - 1];
      const manual = next?.pageBreakBefore;
      const position = manual?.position ?? (page.explicit ? previous.endPosition
        : next ? (next.resolvePosition ? next.resolvePosition() : next.position) : view.state.doc.content.size);
      const height = Math.max(0, contentHeight - page.bodyHeight) + chrome;
      boundaries.push({ position, height, kind: manual || page.explicit ? "explicit" : "automatic", noteReserve: true, pageIndex: index,
        ...(manual ? { placement: "row", columns: manual.columns }
          : next?.placement ? { placement: next.placement, columns: next.columns } : {}),
        ...(!manual && next?.resolvePeers ? { peers: next.resolvePeers(height) } : {}),
      });
    }
    return { boundaries, hiddenSources, notePageStride: contentHeight + chrome, notes: [...notes.values()].map(({ end, ...note }) => note), tailHeight: Math.max(0, contentHeight - pages.at(-1).bodyHeight) };
  } finally {
    checkpoint.finish();
    view.destroy();
  }
}

function followingLineTop(view, position, cache) {
  const caret = view.coordsAtPos(position, 1);
  const resolved = view.state.doc.resolve(position);
  const root = resolved.parent.inlineContent
    ? view.nodeDOM(resolved.before()) : view.nodeDOM(position);
  if (!(root instanceof HTMLElement)) return caret.top;
  let rects = cache.get(root);
  if (!rects) {
    rects = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let text;
    while ((text = walker.nextNode())) {
      if (text.parentElement.closest(".katex-mathml, .infinite-pm-page-gap")) continue;
      range.selectNodeContents(text);
      rects.push(...range.getClientRects());
    }
    for (const image of root.querySelectorAll("img")) rects.push(image.getBoundingClientRect());
    cache.set(root, rects);
  }
  let top = caret.top;
  for (const rect of rects) {
    if (rect.width > 0 && rect.bottom > caret.top && rect.top < caret.bottom) top = Math.min(top, rect.top);
  }
  return top;
}

// Spacers participate in the local paragraph/list/table layout. Page chrome
// belongs to the physical page, never to an indented or clipped ancestor.
function paintPageGaps(view, layer) {
  const page = layer.parentElement;
  const bounds = page.getBoundingClientRect();
  const style = getComputedStyle(page);
  // offsetWidth rounds fractional millimeter widths to an integer. Using it
  // as a scale introduces an error that accumulates over every physical page.
  const extraWidth = style.boxSizing === "border-box" ? 0
    : [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth]
      .reduce((sum, value) => sum + (Number.parseFloat(value) || 0), 0);
  const scale = bounds.width / (Number.parseFloat(style.width) + extraWidth) || 1;
  const viewport = window.innerHeight || 1000;
  const glyphCache = new Map();
  const pageTops = [0];
  const paddingTop = millimetersToPixels(style.getPropertyValue("--page-padding-top"));
  let chromeIndex = 0;
  const fragments = [...view.dom.querySelectorAll(".infinite-pm-page-gap:not([data-secondary])")].map((gap) => {
    const rect = gap.getBoundingClientRect();
    pageTops.push((rect.bottom - bounds.top) / scale - page.clientTop - paddingTop);
    if (rect.bottom < -viewport || rect.top > viewport * 2) return null;
    const paint = layer.children[chromeIndex++] ?? document.createElement("div");

    const chromeHeight = paddingTop + millimetersToPixels(style.getPropertyValue("--page-padding-bottom")) + PAGE_GAP_PX;
    const paintTop = gap.dataset.noteReserve ? Math.max(rect.top, rect.bottom - chromeHeight * scale) : rect.top;
    const topValue = `${(paintTop - bounds.top) / scale - page.clientTop}px`;
    let bottom = rect.bottom;
    const position = Number(gap.dataset.position);
    if (gap.tagName !== "TR") {
      // A following inline atom can shift the next baseline above the block
      // spacer's bottom. Use the actual caret edge so chrome never masks text.
      const nextTop = followingLineTop(view, position, glyphCache);
      if (nextTop > rect.top) bottom = Math.min(bottom, nextTop);
    }
    const heightValue = `${Math.max(0, (bottom - paintTop) / scale - (gap.tagName === "TR" ? 1 : 0))}px`;
    return { paint, topValue, heightValue };
  });
  // Finish all geometry reads before modifying the live chrome.
  for (const { paint, topValue, heightValue } of fragments.filter(Boolean)) {
    if (!paint.className) paint.className = "infinite-pm-page-chrome";
    if (paint.style.top !== topValue) paint.style.top = topValue;
    if (paint.style.height !== heightValue) paint.style.height = heightValue;
    if (paint.parentElement !== layer) layer.appendChild(paint);
  }
  while (layer.children.length > chromeIndex) layer.lastElementChild.remove();
  return pageTops;
}

// Inserting a widget inside a text line or a table can shift the widget's
// edge relative to the measured line break. Anchor each committed spacer to
// the same physical page grid as the footnote placements before painting.
function reconcileNotePageGaps(view, stride) {
  if (!stride) return;
  const bounds = view.dom.getBoundingClientRect();
  const scale = bounds.width / parseFloat(getComputedStyle(view.dom).width) || 1;
  const gaps = [...view.dom.querySelectorAll('.infinite-pm-page-gap[data-note-reserve]')];
  const corrections = new Map();
  let accumulated = 0;
  for (const gap of gaps) {
    if (gap.dataset.secondary) continue;
    const index = Number(gap.dataset.pageIndex);
    const height = parseFloat(gap.style.height);
    const bottom = (gap.getBoundingClientRect().bottom - bounds.top) / scale;
    const correction = Math.max(-height, (index + 1) * stride - bottom - accumulated);
    if (!Number.isFinite(correction)) continue;
    accumulated += correction;
    corrections.set(index, correction);
  }
  for (const gap of gaps) {
    const correction = corrections.get(Number(gap.dataset.pageIndex));
    if (!correction || Math.abs(correction) < 0.25) continue;
    gap.style.height = Math.max(0, parseFloat(gap.style.height) + correction) + 'px';
    if (gap.tagName === 'TR') gap.firstElementChild.firstElementChild.style.height = gap.style.height;
  }
}

function setFinalPageTail(view, tailHeight) {
  const value = tailHeight > 0 ? `${tailHeight}px` : "";
  if (view.dom.style.paddingBottom !== value) view.dom.style.paddingBottom = value;
}

function layoutSignature(view, page) {
  if (!page) return "seamless";
  const style = getComputedStyle(page);
  const textStyle = getComputedStyle(view.dom);
  const surface = page.closest(".infinite-pm-surface");
  // Zoom transforms affect the painted page, never its flow dimensions.
  const flowStyles = Array.from(surface?.style ?? [])
    .filter(name => name !== 'transform' && name !== 'transform-origin')
    .map(name => [name, surface.style.getPropertyValue(name), surface.style.getPropertyPriority(name)]);
  return [
    surface?.className, JSON.stringify(flowStyles), surface?.lang,
    style.width, view.dom.clientWidth,
    ...["--page-height", "--page-padding-top", "--page-padding-bottom",
      "--page-padding-left", "--page-padding-right"].map(name => style.getPropertyValue(name)),
    textStyle.fontFamily, textStyle.fontSize, textStyle.lineHeight,
    defaultNoteKind(view.dom),
  ].join("|");
}

export function paginationPlugin(options = {}) {
  return new Plugin({
    key: paginationKey,
    state: {
      init: (_, state) => ({ positions: [], notes: [], hiddenSources: [], decorations: DecorationSet.empty, document: state.doc, dirty: false }),
      apply(transaction, previous) {
        const meta = transaction.getMeta(paginationKey);
        const boundaries = Array.isArray(meta) ? meta : meta?.boundaries;
        if (boundaries) {
          return {
            positions: boundaries,
            notes: meta.notes ?? [],
            hiddenSources: meta.hiddenSources ?? [],
            decorations: decorationSet(transaction.doc, boundaries, meta.notes, meta.hiddenSources),
            document: transaction.doc,
            dirty: false,
          };
        }
        if (transaction.docChanged) {
          const doc = transaction.doc;
          const positions = previous.positions.map((boundary) => ({
            ...boundary,
            position: transaction.mapping.map(boundary.position),
            peers: (boundary.peers ?? []).map(peer => ({ ...peer, position: transaction.mapping.map(peer.position) })),
          }));
          const notes = (previous.notes ?? []).map(note => ({
            ...note,
            position: transaction.mapping.map(note.position),
            endPosition: transaction.mapping.map(note.endPosition),
            gaps: note.gaps.map(gap => ({ ...gap, position: transaction.mapping.map(gap.position) })),
          }));
          const hiddenSources = (previous.hiddenSources ?? []).map(source => ({
            ...source,
            position: transaction.mapping.map(source.position),
            endPosition: transaction.mapping.map(source.endPosition),
          }));
          let decorations = previous.decorations.map(transaction.mapping, doc);
          const validNotes = notes.filter(note => {
            const node = note.position >= 0 && note.endPosition <= doc.content.size ? doc.nodeAt(note.position) : null;
            return node?.type.name === "footnote_definition" && note.position + node.nodeSize === note.endPosition;
          }).map(note => ({
            ...note,
            gaps: note.gaps.filter(gap => gap.position > note.position && gap.position < note.endPosition),
          }));
          const validHidden = hiddenSources.filter(source => {
            const node = source.position >= 0 && source.endPosition <= doc.content.size ? doc.nodeAt(source.position) : null;
            return Boolean(node) && source.position + node.nodeSize === source.endPosition;
          });
          const droppedNote = validNotes.some(note =>
            !decorations.find(note.position, note.endPosition, spec => spec.kind === "footnote")
              .some(item => item.from === note.position && item.to === note.endPosition));
          const droppedHidden = validHidden.some(source =>
            !decorations.find(source.position, source.endPosition, spec => spec.kind === "hidden-source")
              .some(item => item.from === source.position && item.to === source.endPosition));
          const expectedGaps = previous.positions.reduce((sum, boundary) => sum + 1 + (boundary.peers?.length ?? 0), 0);
          const droppedGap = Boolean(transaction.getMeta("infinite-preserve-pagination"))
            && expectedGaps > 0
            && decorations.find(0, doc.content.size, spec => spec.kind === "page-gap").length < expectedGaps;
          let dirty = previous.dirty ?? false;
          if (droppedNote || droppedHidden || droppedGap) {
            const validPositions = positions
              .filter(boundary => validBoundaryPosition(doc, boundary.position, boundary.placement))
              .map(boundary => ({
                ...boundary,
                peers: (boundary.peers ?? []).filter(peer => validBoundaryPosition(doc, peer.position, boundary.placement)),
              }));
            decorations = decorationSet(doc, validPositions, validNotes, validHidden);
            dirty = true;
          }
          return {
            positions,
            decorations,
            notes,
            hiddenSources,
            document: doc,
            revealCaret: meta?.revealCaret ? transaction.selection.head : null,
            dirty,
          };
        }
        return previous;
      },
    },
    props: {
      decorations(state) {
        return paginationKey.getState(state)?.decorations ?? null;
      },
    },
    view(view) {
      const metrics = { started: 0, committed: 0, cancelled: 0, maxMeasureSliceMs: 0, maxCommitMs: 0, maxPaintMs: 0 };
      metricsByView.set(view, metrics);
      const ownsScope = !options.schedulerScope;
      const scope = options.schedulerScope ?? new DocumentScheduler().attach('wysiwyg', view.dom);
      scope.setLayoutState('pending');
      const setLayoutState = state => {
        if (!scope.current()) return;
        scope.setLayoutState(state);
        if (page) page.dataset.paginationState = state;
      };
      let editPending = false;
      let pendingCaret = null;
      let activeJob = null;
      let destroyed = false;
      const workspace = new MeasurementWorkspace(view);
      let measurementCache = new WeakMap();
      let lastDocument = null;
      let lastSignature = null;
      let lastPageStatus = null;
      const reportPageStatus = () => {
        if (!options.onPageChange) return;
        const boundaries = paginationKey.getState(view.state)?.positions ?? [];
        const next = pageStatusAtPosition(boundaries, view.state.selection.head);
        const note = paginationKey.getState(view.state)?.notes?.find(note => view.state.selection.head > note.position && view.state.selection.head < note.endPosition);
        if (note) next.current = note.gaps.filter(gap => gap.position <= view.state.selection.head).at(-1)?.page ?? note.page;
        if (lastPageStatus?.current === next.current && lastPageStatus.total === next.total) return;
        lastPageStatus = next;
        options.onPageChange(next);
      };
      const page = view.dom.closest(".infinite-pm-page");
      const layer = document.createElement("div");
      layer.className = "infinite-pm-pagination-layer";
      layer.setAttribute("aria-hidden", "true");
      page?.appendChild(layer);
      const furniture = document.createElement("div");
      furniture.className = "infinite-pm-furniture-layer";
      Object.assign(furniture.style, { position: "absolute", inset: "0", zIndex: "3", pointerEvents: "none" });
      page?.appendChild(furniture);
      const furnitureWarning = document.createElement("div");
      furnitureWarning.className = "editor-layout-status";
      furnitureWarning.setAttribute("role", "status");
      furnitureWarning.hidden = true;
      page?.parentElement.appendChild(furnitureWarning);
      const status = document.createElement("div");
      status.className = "editor-layout-status";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      status.textContent = "正在调整页面…";
      status.hidden = true;
      status.addEventListener("animationend", () => {
        if (!status.hidden && status.classList.contains("editor-layout-status-delayed")) {
          status.removeAttribute("aria-hidden");
        }
      });
      // The editor viewport is transformed for zoom. A fixed child there is
      // scaled and clipped, so keep user feedback at the document level.
      document.body.appendChild(status);
      const paint = () => {
        if (destroyed || !page) return;
        const start = performance.now();
        const pageTops = paintPageGaps(view, layer);
        if (!page.closest(".infinite-pm-surface")?.classList.contains("paged")) {
          furniture.replaceChildren();
          furnitureWarning.hidden = true;
        } else {
          const metrics = pageMetrics(page);
          const bounds = page.getBoundingClientRect();
          const scale = bounds.width / parseFloat(getComputedStyle(page).width) || 1;
          const total = (paginationKey.getState(view.state)?.positions.length ?? 0) + 1;
          page.dataset.pageCount = String(total);
          // Physical edges come from the committed spacers. Inline and table
          // rounding can accumulate, so index * nominal page height drifts.
          const geometries = [];
          const viewport = window.innerHeight || 1000;
          for (let index = 0; index < pageTops.length; index++) {
            const top = pageTops[index];
            const bottom = index + 1 < pageTops.length ? pageTops[index + 1] - 20 : page.clientHeight;
            if (bounds.top + bottom * scale < -viewport || bounds.top + top * scale > 2 * viewport) continue;
            geometries.push(pageGeometry(metrics, index, top, bottom - top));
          }
          const error = renderPageFurniture(furniture, readPageFurniture(), geometries, metrics, total);
          furnitureWarning.textContent = error || "";
          furnitureWarning.hidden = !error;
        }
        metrics.maxPaintMs = Math.max(metrics.maxPaintMs, performance.now() - start);
      };
      const schedulePaint = () => {
        if (destroyed || !scope.current()) return;
        scope.schedule('page-paint', paint, { frame: true, content: false, keep: true });
      };
      const schedule = () => {
        if (destroyed || !scope.current() || (activeJob && !activeJob.signal.aborted)) return;
        scope.schedule('pagination', async job => {
          if (activeJob) await cancellable(activeJob.drained, job.signal);
          if (!job.current() || destroyed || view.composing) return;
          const signature = layoutSignature(view, page);
          if (lastDocument === view.state.doc && lastSignature === signature) {
            // A job can be cancelled after committing geometry but before its
            // final paint. Its replacement still owns completing readiness.
            if (scope.layoutState !== 'idle' && scope.layoutState !== 'error') {
              paint();
              setLayoutState('idle');
              page?.removeAttribute('aria-busy');
              status.hidden = true;
              status.setAttribute('aria-hidden', 'true');
            }
            return;
          }
          if (signature !== lastSignature) measurementCache = new WeakMap();
          const controller = job;
          activeJob = job;
          metrics.started++;
          const quietForTyping = editPending;
          editPending = false;
          status.textContent = "正在调整页面…";
          status.classList.toggle("editor-layout-status-delayed", quietForTyping);
          if (quietForTyping) status.setAttribute("aria-hidden", "true");
          else status.removeAttribute("aria-hidden");
          status.hidden = false;
          const documentNode = view.state.doc;
          if (page) {
            setLayoutState('working');
            page.setAttribute("aria-busy", "true");
          }
          try {
            // Paint the status layer before measuring. Typing jobs reveal it
            // only after the CSS delay, so quick edits stay visually quiet;
            // the prepared layer can still appear during a long layout task.
            await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve, 0)));
            checkCancelled(controller.signal);
            await cancellable(mathRenderingSettled(), controller.signal);
            checkCancelled(controller.signal);
            const layout = await measuredLayout(view, measurementCache, controller.signal, workspace, metrics);
            checkCancelled(controller.signal);
            if (!job.current() || destroyed || view.state.doc !== documentNode || layoutSignature(view, page) !== signature) return;
            lastDocument = documentNode;
            lastSignature = signature;
            const commitStart = performance.now();
            setPaginationBoundaries(view, layout.boundaries, layout.notes, layout.hiddenSources);
            if (view.state.doc !== documentNode) return;
            setFinalPageTail(view, layout.tailHeight);
            // Replacing bracketed labels with superscripts can remove a line.
            // Align footers after that reflow, even when spacers were reused.
            formatFootnotes(view.dom, defaultNoteKind(view.dom));
            reconcileNotePageGaps(view, layout.notePageStride);
            // The page gap is created asynchronously, after ProseMirror's scroll.
            if (pendingCaret != null && view.state.selection.empty && view.state.selection.head === pendingCaret) {
              scrollSelectionIntoView(view);
            }
            pendingCaret = null;
            reportPageStatus();
            metrics.maxCommitMs = Math.max(metrics.maxCommitMs, performance.now() - commitStart);
            metrics.committed++;
            await yieldToInput(controller.signal);
            if (page) {
              paint();
              setLayoutState('idle');
              page.removeAttribute("aria-busy");
            }
          } catch (error) {
            if (error.name === "AbortError") metrics.cancelled++;
            if (error.name !== "AbortError") {
              lastDocument = documentNode;
              lastSignature = signature;
              setLayoutState('error');
              page?.removeAttribute("aria-busy");
              status.textContent = "页面排版失败，请调整页面设置后重试";
              status.classList.remove("editor-layout-status-delayed");
              status.removeAttribute("aria-hidden");
              status.hidden = false;
              console.error("Pagination failed", error);
            }
          } finally {
            if (job.current() && page?.dataset.paginationState !== "error") {
              status.hidden = true;
              status.setAttribute("aria-hidden", "true");
            }
            if (activeJob === job) activeJob = null;
            if (!destroyed && scope.current() && (!scope.tasks.has('pagination') || scope.tasks.get('pagination') === job)
              && (lastDocument !== view.state.doc || lastSignature !== layoutSignature(view, page))) schedule();
          }
        }, { frame: true, delay: editPending ? 80 : 0, maxWait: 250 });
      };
      const invalidate = () => { lastSignature = null; scope.cancel('pagination'); schedule(); };
      scope.resumeLayout = schedule;
      const compositionEnd = () => {
        scope.schedule('composition-layout', schedule, { delay: 50, content: false });
      };
      const observer = typeof ResizeObserver === "undefined"
        ? { observe() {}, disconnect() {} }
        : new ResizeObserver(schedule);
      observer.observe(view.dom);
      if (page) observer.observe(page);
      const attributes = typeof MutationObserver === "undefined"
        ? { observe() {}, disconnect() {} }
        : new MutationObserver(schedule);
      if (page) attributes.observe(page, { attributes: true, attributeFilter: ["class", "style"] });
      const surface = page?.closest(".infinite-pm-surface");
      if (surface) attributes.observe(surface, { attributes: true, attributeFilter: ["class", "style", "lang"] });
      window.addEventListener("resize", schedule, { passive: true });
      window.addEventListener('infinite-editor-zoom', schedulePaint);
      window.addEventListener('infinite-page-furniture-change', schedulePaint);
      window.addEventListener("scroll", schedulePaint, { passive: true, capture: true });
      window.addEventListener("infinite-math-renderer-ready", invalidate);
      document.fonts?.addEventListener("loadingdone", invalidate);
      view.dom.addEventListener("load", invalidate, true);
      view.dom.addEventListener("compositionend", compositionEnd);
      schedule();
      return {
        update(nextView, previousState) {
          // Selection moves and our own decoration transactions do not change
          // content. Neither should launch another full-document layout pass.
          if (nextView.state.doc !== previousState.doc) {
            pendingCaret = paginationKey.getState(nextView.state).revealCaret;
            if (ownsScope) scope.scheduler.contentChanged();
            scope.cancel('pagination');
            editPending = true;
            setLayoutState('pending');
            schedule();
          }
          reportPageStatus();
        },
        destroy() {
          destroyed = true;
          for (const lane of ['pagination', 'page-paint', 'composition-layout']) scope.cancel(lane);
          if (ownsScope) scope.dispose();
          page?.removeAttribute("aria-busy");
          status.remove();
          setFinalPageTail(view, 0);
          observer.disconnect();
          attributes.disconnect();
          layer.remove();
          furniture.remove();
          furnitureWarning.remove();
          workspace.destroy();
          window.removeEventListener("resize", schedule);
          window.removeEventListener('infinite-editor-zoom', schedulePaint);
          window.removeEventListener('infinite-page-furniture-change', schedulePaint);
          window.removeEventListener("scroll", schedulePaint, true);
          window.removeEventListener("infinite-math-renderer-ready", invalidate);
          document.fonts?.removeEventListener("loadingdone", invalidate);
          view.dom.removeEventListener("load", invalidate, true);
          view.dom.removeEventListener("compositionend", compositionEnd);
        },
      };
    },
  });
}
