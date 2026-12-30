import { defaultNoteKind, FOOTNOTE_GAP, footnoteSourceSpacers, noteKind, planNotePages, referenceLine } from '../notes.js';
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
  const startElement = start.node.nodeType === Node.TEXT_NODE ? start.node.parentElement : start.node;
  const paperBlock = '.paper-abstract, .paper-author';
  if (startElement.closest?.(paperBlock)) {
    const continued = copy.matches(paperBlock) ? copy : copy.querySelector(paperBlock);
    if (continued) continued.dataset.splitContinuation = 'true';
  }
  return copy;
}

function measureFlow(root, authorBudget = 0) {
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
    if (element.matches('img, hr, .infinite-math.math-display, .infinite-page-break')
      || (element.matches('.paper-author') && bounds.height <= authorBudget)) {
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
      if (units.length > start && element.matches('[data-footnote-definition], blockquote, .paper-abstract, .paper-author')) {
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
  const footnotes = new Set();
  const includeDefinition = dom => {
    const id = dom.dataset.footnoteDefinition;
    if (noteKind(id, kind) !== 'footnote') return;
    footnotes.add(dom);
    if (referenced.has(id)) notes.set(id, { id, dom });
  };
  for (const node of nodes) {
    if (node.matches('[data-footnote-definition]')) includeDefinition(node);
    node.querySelectorAll('[data-footnote-definition]').forEach(includeDefinition);
  }
  const hidden = new Set(footnoteSourceSpacers(nodes, node => footnotes.has(node), node =>
    node.matches('p') && !node.textContent.trim() && [...node.children].every(child => child.matches('br'))
    && !node.style.textAlign && !node.dataset.indent && !node.style.marginInlineStart && !node.dataset.explicitPageBreak));
  for (const node of footnotes) {
    if (notes.has(node.dataset.footnoteDefinition)) continue;
    if (nodes.includes(node)) hidden.add(node);
    else node.remove();
  }
  if (hidden.size) {
    const flow = nodes.filter(node => !hidden.has(node));
    nodes.splice(0, nodes.length, ...flow);
  }
  if (!notes.size) return false;
  const measurement = createPage(pages, false);
  try {
    const contentHeight = measurement.content.clientHeight;
    if (contentHeight <= 0) throw new Error('无法测量脚注页面高度');
    Object.assign(measurement.content.style, { height: 'auto', minHeight: '0', overflow: 'visible', position: 'relative' });
    const body = createBody();
    const noteMeasures = document.createElement('div');
    noteMeasures.className = 'document-footnotes';
    Object.assign(noteMeasures.style, { position: 'absolute', top: '0', width: '100%' });
    measurement.content.append(body, noteMeasures);
    for (const node of nodes) {
      if (node.dataset.explicitPageBreak) {
        const marker = document.createElement('div');
        marker.className = 'infinite-page-break';
        marker.style.display = 'block';
        body.appendChild(marker);
        delete node.dataset.explicitPageBreak;
      }
      body.appendChild(node);
    }
    for (const note of notes.values()) {
      noteMeasures.appendChild(note.dom);
      note.dom.dataset.noteKind = 'footnote';
    }
    const blocks = measureFlow(body, contentHeight / 2);
    const origin = body.getBoundingClientRect().top;
    for (const ref of body.querySelectorAll('[data-footnote-reference]')) {
      if (ref.closest('[data-footnote-definition]')) continue;
      const block = referenceLine(blocks, ref, origin);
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
    let allowance = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const plan = planNotePages(blocks, notes, contentHeight, { gap: FOOTNOTE_GAP, allowance });
      const rendered = plan.map(page => {
        const current = createPage(pages, false);
        const pageBody = createBody();
        current.content.appendChild(pageBody);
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
          pageBody.append(...copy.childNodes);
        }
        let area = null;
        if (page.segments.length) {
          current.content.classList.add('document-page-with-notes');
          current.content.style.rowGap = page.end > page.start ? FOOTNOTE_GAP + 'px' : '0';
          area = document.createElement('div');
          area.className = 'document-footnotes';
          for (const { note, from, to } of page.segments) {
            const copy = cloneRange(note.dom, note.units[from].start, note.units[to]?.start ?? end(note.dom));
            if (from) {
              copy.prepend(note.dom.querySelector('.footnote-label').cloneNode(true));
              copy.dataset.noteContinuation = 'true';
            }
            area.appendChild(copy);
          }
          current.content.appendChild(area);
        }
        return { ...current, pageBody, area };
      });

      // Fragmentation can change actual line breaks (for example in an
      // indented paragraph or a table with repeated headers). Fit the real
      // body and note regions before accepting a page. Neither is clipped.
      let reflow = 0;
      let oversized = 0;
      rendered.forEach(({ page, pageBody, area }, index) => {
        const bodyOverflow = pageBody.scrollHeight - (area ? pageBody.clientHeight : contentHeight);
        const noteHeight = area?.getBoundingClientRect().height ?? 0;
        const overflow = Math.max(bodyOverflow, noteHeight - contentHeight);
        if (!area && overflow > 1 && plan[index].bodyHeight > contentHeight + 1) {
          page.classList.add('contains-oversized-block');
          oversized++;
          return;
        }
        if (overflow > 1) {
          // Moving the same line break a few pixels at a time can never
          // eliminate fixed fragment costs, such as a table's block margins.
          const estimated = plan[index].bodyHeight + plan[index].segments.reduce((sum, segment) => sum + segment.height, 0);
          const drift = pageBody.scrollHeight + noteHeight - estimated;
          reflow = Math.max(reflow, overflow + 1, drift - allowance + 1);
        }
      });
      if (!reflow) return { oversized };
      rendered.forEach(({ page }) => page.remove());
      allowance += reflow;
    }
    throw new Error('正文和脚注无法在可用的页面区域内完成分页');
  } finally {
    measurement.page.remove();
  }
}

function createBody() {
  const body = document.createElement('div');
  body.className = 'document-page-body markdown-rendered-html';
  return body;
}
