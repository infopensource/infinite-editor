import { defaultNoteKind, noteKind, planNotePages } from '../notes.js';
import { tableRowGroups } from '../table_layout.js';

const before = node => ({ node: node.parentNode, offset: [...node.parentNode.childNodes].indexOf(node) });
const end = node => ({ node, offset: node.childNodes.length });

// Preserve the formatting/list/table ancestors when a range starts mid-block.
function cloneRange(root, start, finish) {
  const range = document.createRange();
  range.setStart(start.node, start.offset);
  range.setEnd(finish.node, finish.offset);
  let fragment = range.cloneContents();
  let ancestor = range.commonAncestorContainer;
  if (ancestor.nodeType === Node.TEXT_NODE) ancestor = ancestor.parentNode;
  while (ancestor !== root) {
    const wrapper = ancestor.cloneNode(false);
    wrapper.appendChild(fragment);
    fragment = wrapper;
    ancestor = ancestor.parentNode;
  }
  const copy = root.cloneNode(false);
  copy.appendChild(fragment);
  return copy;
}

function measureFlow(root) {
  const origin = root.getBoundingClientRect().top;
  const units = [];
  function visit(element) {
    if (element.matches('.footnote-label')) return;
    const bounds = element.getBoundingClientRect();
    if (element.matches('table')) {
      const rows = [...element.rows];
      for (const { from, to } of tableRowGroups(rows)) {
        const first = rows[from], last = rows[to - 1];
        units.push({ start: before(from ? first : element),
          top: (from ? first.getBoundingClientRect().top : bounds.top) - origin,
          bottom: (to < rows.length ? last.getBoundingClientRect().bottom : bounds.bottom) - origin,
          table: from ? element : null,
          repeatHeaderHeight: from && element.tHead && first.parentElement !== element.tHead
            ? element.tHead.getBoundingClientRect().height : 0,
        });
      }
      return;
    }
    if (element.matches('img, hr, .infinite-math.math-display, .infinite-page-break')) {
      units.push({ start: before(element), top: bounds.top - origin, bottom: bounds.bottom - origin,
        forcePageBreakAfter: element.matches('.infinite-page-break') });
      return;
    }
    if (element.matches('p, pre, h1, h2, h3, h4, h5, h6, li')) {
      const fragments = [];
      const nested = [];
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if (node.matches('ul, ol, table, blockquote')) { nested.push(node); return NodeFilter.FILTER_REJECT; }
            if (node.matches('img, .infinite-math')) return NodeFilter.FILTER_ACCEPT;
            return NodeFilter.FILTER_SKIP;
          }
          return NodeFilter.FILTER_ACCEPT;
        },
      });
      let node;
      const range = document.createRange();
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight) || 0;
      while ((node = walker.nextNode())) {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const rect = node.getBoundingClientRect();
          fragments.push({ start: before(node), top: rect.top - origin, bottom: rect.bottom - origin });
          continue;
        }
        if (!node.length || node.parentElement.closest('.katex')) continue;
        range.selectNodeContents(node);
        let previous = -Infinity;
        for (const rect of range.getClientRects()) {
          if (!rect.height || Math.abs(previous - rect.top) < 1) continue;
          let offset = 0;
          if (previous !== -Infinity) {
            let low = 0, high = node.length - 1;
            while (low <= high) {
              const middle = Math.floor((low + high) / 2);
              range.setStart(node, middle); range.setEnd(node, middle + 1);
              const glyph = range.getClientRects()[0];
              if (glyph?.top >= rect.top - 1) { offset = middle; high = middle - 1; }
              else low = middle + 1;
            }
            // Avoid splitting UTF-16 surrogate pairs and grapheme clusters.
            const boundaries = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(node.data)];
            offset = boundaries.findLast(part => part.index <= offset)?.index ?? 0;
          }
          const leading = Math.max(0, lineHeight - rect.height) / 2;
          fragments.push({ start: { node, offset }, top: rect.top - leading - origin, bottom: rect.bottom + leading - origin });
          previous = rect.top;
        }
      }
      const lines = [];
      for (const fragment of fragments) {
        const last = lines.at(-1);
        if (last && fragment.top < last.bottom - 1 && fragment.bottom > last.top + 1) {
          last.top = Math.min(last.top, fragment.top); last.bottom = Math.max(last.bottom, fragment.bottom);
        } else lines.push(fragment);
      }
      if (!lines.length && !nested.length) lines.push({ start: before(element), top: bounds.top - origin, bottom: bounds.bottom - origin });
      if (lines.length) {
        lines[0].start = before(element);
        lines[0].top = bounds.top - origin;
        if (!nested.length) lines.at(-1).bottom = Math.max(lines.at(-1).bottom, bounds.bottom - origin);
        units.push(...lines);
      }
      nested.forEach(visit);
      return;
    }
    if (element.children.length) {
      const start = units.length;
      [...element.children].forEach(visit);
      if (units.length > start && element.matches('[data-footnote-definition], blockquote')) {
        units[start].start = before(element);
        units[start].top = bounds.top - origin;
        units.at(-1).bottom = Math.max(units.at(-1).bottom, bounds.bottom - origin);
      }
    } else if (bounds.height > 0) units.push({ start: before(element), top: bounds.top - origin, bottom: bounds.bottom - origin });
  }
  [...root.children].forEach(visit);
  return units;
}

export function paginateNotes(nodes, pages, createPage, root) {
  const kind = defaultNoteKind(root);
  const referenced = new Set();
  for (const node of nodes) for (const ref of node.querySelectorAll('[data-footnote-reference]')) {
    if (!ref.closest('[data-footnote-definition]')) referenced.add(ref.dataset.footnoteReference);
  }
  const notes = new Map();
  const includeDefinition = dom => {
    const id = dom.dataset.footnoteDefinition;
    if (referenced.has(id) && noteKind(id, kind) === 'footnote') notes.set(id, { id, dom });
  };
  for (const node of nodes) {
    if (node.matches('[data-footnote-definition]')) includeDefinition(node);
    node.querySelectorAll('[data-footnote-definition]').forEach(includeDefinition);
  }
  if (!notes.size) return false;
  const measurement = createPage(pages, false);
  const contentHeight = measurement.content.clientHeight;
  if (contentHeight <= 0) throw new Error('无法测量脚注页面高度');
  Object.assign(measurement.content.style, { height: 'auto', minHeight: '0', overflow: 'visible', position: 'relative' });
  for (const node of nodes) {
    if (node.dataset.explicitPageBreak) {
      const marker = document.createElement('div');
      marker.className = 'infinite-page-break';
      // It must be measurable, but consume no body height.
      marker.style.display = 'block';
      measurement.content.appendChild(marker);
      delete node.dataset.explicitPageBreak;
    }
    measurement.content.appendChild(node);
  }
  for (const note of notes.values()) {
    if (note.dom.parentElement !== measurement.content) measurement.content.appendChild(note.dom);
    Object.assign(note.dom.style, { position: 'absolute', top: '0', left: '0', width: '100%', margin: '0' });
  }
  // Exclude floating definitions from body measurement while leaving their
  // content in the same font/width context for note measurements.
  const body = document.createElement('div');
  measurement.content.appendChild(body);
  for (const node of [...measurement.content.children]) if (node !== body && !notes.has(node.dataset.footnoteDefinition)) body.appendChild(node);
  const blocks = measureFlow(body);
  const origin = body.getBoundingClientRect().top;
  for (const ref of body.querySelectorAll('[data-footnote-reference]')) {
    if (ref.closest('[data-footnote-definition]')) continue;
    const bounds = ref.getBoundingClientRect();
    const center = (bounds.top + bounds.bottom) / 2 - origin;
    const block = blocks.find(block => center >= block.top - 1 && center <= block.bottom + 1);
    if (block) (block.notes ??= []).push(ref.dataset.footnoteReference);
  }
  for (const note of notes.values()) {
    note.units = measureFlow(note.dom);
    let previous = 0;
    note.units.forEach((unit, index) => {
      if (!index) unit.start = { node: note.dom, offset: 0 };
      const bottom = index === note.units.length - 1 ? Math.max(unit.bottom, note.dom.getBoundingClientRect().height) : unit.bottom;
      unit.height = Math.max(0, bottom - previous);
      previous = bottom;
    });
    if (!note.units.length) note.units = [{ start: { node: note.dom, offset: 0 }, height: note.dom.getBoundingClientRect().height }];
  }
  const plan = planNotePages(blocks, notes, contentHeight);
  let oversized = 0;
  for (const page of plan) {
    const current = createPage(pages, false);
    current.content.style.position = 'relative';
    if (page.end > page.start) {
      const copy = cloneRange(body, blocks[page.start].start, blocks[page.end]?.start ?? end(body));
      const table = blocks[page.start].table;
      if (table) {
        const continued = copy.querySelector('table');
        if (continued && !continued.tHead && table.tHead) continued.prepend(table.tHead.cloneNode(true));
        if (continued && !continued.querySelector(':scope > colgroup')) {
          continued.prepend(...Array.from(table.querySelectorAll(':scope > colgroup'), group => group.cloneNode(true)));
        }
      }
      current.content.append(...copy.childNodes);
    }
    if (page.bodyHeight > contentHeight + 1) { current.page.classList.add('contains-oversized-block'); oversized++; }
    if (page.segments.length) {
      const area = document.createElement('div');
      area.className = 'document-footnotes';
      Object.assign(area.style, { position: 'absolute', bottom: '0', left: '0', width: '100%' });
      for (const segment of page.segments) {
        const note = segment.note;
        const copy = cloneRange(note.dom, note.units[segment.from].start, note.units[segment.to]?.start ?? end(note.dom));
        copy.removeAttribute('style');
        copy.dataset.noteKind = 'footnote';
        if (segment.from) {
          const label = document.createElement('span');
          label.className = 'footnote-label'; label.textContent = `[${note.id}]`;
          copy.prepend(label);
          copy.dataset.noteContinuation = 'true';
        }
        // Use the measured fragment height; continuation labels must not add
        // a second line or change the available space reserved by the planner.
        copy.style.cssText = `margin:0;height:${segment.height}px;overflow:hidden;`;
        area.appendChild(copy);
      }
      current.content.appendChild(area);
    }
  }
  measurement.page.remove();
  return { oversized };
}
