const explicitFootnote = /^f[0-9]+$/iu;

// Legacy HTML and inherited definitions accept the same escaped footnote IDs
// without interpreting arbitrary backslashes as note markers.
export const noteReferencePattern = /\[\^(\\[fF][0-9]{1,997}|[^\[\]\\\r\n]{1,999})\]/gu;

function unescapeFootnote(id) {
  return id.startsWith("\\") && explicitFootnote.test(id.slice(1)) ? id.slice(1) : id;
}

// Identifiers stay stable in Markdown; changing the default never rewrites them.
export function noteKind(identifier, defaultKind = "endnote") {
  const id = String(identifier).toLowerCase();
  if (explicitFootnote.test(unescapeFootnote(id))) return "footnote";
  if (/^e\d+$/u.test(id)) return "endnote";
  return defaultKind === "footnote" ? "footnote" : "endnote";
}

export function noteLabel(identifier) {
  const id = String(identifier);
  const unescaped = unescapeFootnote(id);
  const label = unescaped === id && explicitFootnote.test(id) ? id.slice(1) : unescaped;
  return "[" + label + "]";
}

// Markdown identifiers are durable links. Only numeric footnotes participate
// in the display sequence. Named and escaped labels are supplied by the author.
export function footnoteNumbers(references, definitions, kind) {
  const numbers = new Map();
  for (const id of references) {
    if (!numbers.has(id) && definitions.has(id) && /^f?\d+$/iu.test(id) && noteKind(id, kind) === "footnote") {
      numbers.set(id, String(numbers.size + 1));
    }
  }
  return numbers;
}

export function formatFootnotes(root, kind) {
  const definitions = new Map();
  for (const node of root.querySelectorAll("[data-footnote-definition]")) {
    definitions.set(node.dataset.footnoteDefinition, node);
  }
  const refs = [...root.querySelectorAll("[data-footnote-reference]")];
  const numbers = footnoteNumbers(refs.filter(ref => !ref.closest("[data-footnote-definition]"))
    .map(ref => ref.dataset.footnoteReference), definitions, kind);
  const format = (node, id) => {
    if (!node) return;
    const number = numbers.get(id);
    const label = number ?? noteLabel(id);
    if (node.textContent !== label) node.textContent = label;
    node.toggleAttribute("data-note-number", !!number);
  };
  for (const ref of refs) format(ref, ref.dataset.footnoteReference);
  for (const [id, node] of definitions) format(node.querySelector(".footnote-label"), id);
}

export function defaultNoteKind(element) {
  return element.ownerDocument.defaultView.getComputedStyle(element).getPropertyValue("--document-note-default").trim() === "footnote"
    ? "footnote" : "endnote";
}

// Empty blocks separating footnote definitions belong to the source note
// area. A blank body paragraph before the first note or before subsequent
// visible body content is still an ordinary editable paragraph.
export function footnoteSourceSpacers(blocks, isDefinition, isEmpty) {
  const hidden = [];
  let pending = [];
  let inNotes = false;
  for (const block of blocks) {
    if (isDefinition(block)) {
      hidden.push(...pending);
      pending = [];
      inNotes = true;
    } else if (inNotes && isEmpty(block)) {
      pending.push(block);
    } else {
      pending = [];
      inNotes = false;
    }
  }
  hidden.push(...pending);
  return hidden;
}

// A forward-only page builder: short notes stay together; long notes continue
// on subsequent pages. Each referenced note starts on its first reference's
// page. A repeated reference reuses that definition rather than duplicating it.
// Units are measured lines/atomic blocks, never character-count estimates.
export const FOOTNOTE_GAP = 12;

// Superscripts can have a zero-height box above the line. Use the actual
// glyph and fall back to the nearest line so a note never drops out of flow.
export function referenceLine(blocks, ref, origin) {
  const range = ref.ownerDocument.createRange();
  range.selectNodeContents(ref);
  const rect = range.getBoundingClientRect();
  const center = (rect.top + rect.bottom) / 2 - origin;
  let closest, distance = Infinity;
  for (const block of blocks) {
    if (block.forcePageBreakAfter) continue;
    const gap = Math.max(block.top - center, center - block.bottom, 0);
    if (gap < distance) {
      closest = block;
      distance = gap;
      if (!gap) break;
    }
  }
  return closest;
}

export function planNotePages(blocks, notes, contentHeight, { gap = 0, allowance = 0 } = {}) {
  const pages = [];
  const seen = new Set();
  let pending = [];
  let index = 0;
  const cumulative = new Map([...notes.values()].map(note => {
    const heights = [0];
    for (const unit of note.units) heights.push(heights.at(-1) + unit.height);
    return [note, heights];
  }));
  const heightBetween = (note, from, to = note.units.length) => cumulative.get(note)[to] - cumulative.get(note)[from];
  const minimumCount = entry => !entry.split && heightBetween(entry.note, entry.from) <= contentHeight / 2 ? entry.note.units.length - entry.from : 1;
  const minimum = entry => {
    return heightBetween(entry.note, entry.from, entry.from + minimumCount(entry));
  };
  while (index < blocks.length || pending.length) {
    const start = index;
    const top = pages.length === 0 ? Math.min(0, blocks[index]?.top ?? 0)
      : (blocks[index]?.top ?? 0) - (blocks[index]?.repeatHeaderHeight ?? 0);
    const limit = Math.max(1, contentHeight - allowance);
    let bodyHeight = 0;
    let explicit = false;
    const deferred = [];
    let active = [];
    let reserved = 0;
    // Continuations may occupy whole pages before more body text fits. A
    // continuation need not appear on every intervening page; its source
    // content stays queued until space is available.
    for (const entry of pending) {
      if (deferred.length) { deferred.push(entry); continue; }
      let candidate = entry;
      if (reserved + minimum(candidate) > limit + 0.5) candidate = { ...entry, split: true };
      if (reserved + minimum(candidate) > limit + 0.5) {
        if (!active.length) throw new Error("脚注中的不可分割内容超过页面高度");
        deferred.push(entry);
      } else {
        active.push(candidate);
        reserved += minimum(candidate);
      }
    }
    while (index < blocks.length) {
      const block = blocks[index];
      if (index > start && block.pageBreakBefore) { explicit = true; break; }
      const newIds = [...new Set(block.notes ?? [])].filter(id => notes.has(id) && !seen.has(id));
      let candidates = [...active, ...newIds.map(id => ({ note: notes.get(id), from: 0 }))];
      const height = Math.max(0, Math.max(block.bottom, blocks[index + 1]?.top ?? block.bottom) - top);
      const fits = entries => height + (entries.length ? gap : 0)
        + entries.reduce((total, entry) => total + minimum(entry), 0) <= limit + 0.5;
      if (index === start && !active.length && !fits(candidates)) {
        // Several short notes on the same reference line may need to continue
        // even though each would fit individually. Keep their first lines here.
        candidates = candidates.map(entry => ({ ...entry, split: true }));
      }
      if (!block.forcePageBreakAfter && !fits(candidates)) {
        // Atomic media larger than a page must still make progress. Never
        // silently clip it or enter a pagination loop.
        if (index === start && active.length === 0) {
          if (newIds.length) throw new Error("引用行与脚注内容无法同时放入一页，请增大纸张或缩小内容");
          bodyHeight = height;
          index++;
        }
        break;
      }
      active = candidates;
      newIds.forEach(id => seen.add(id));
      bodyHeight = height;
      index++;
      if (block.forcePageBreakAfter) { explicit = true; break; }
    }
    // Include the inter-block spacing that a page spacer replaces.
    const flowHeight = index > start ? Math.max(bodyHeight, (blocks[index]?.top ?? blocks[index - 1].bottom) - top) : 0;
    const bodyGap = index > start && active.length ? gap : 0;
    let available = Math.max(0, limit - flowHeight - bodyGap);
    const counts = active.map(minimumCount);
    available -= active.reduce((total, entry, i) => total + heightBetween(entry.note, entry.from, entry.from + counts[i]), 0);
    for (let i = 0; i < active.length; i++) {
      const { note, from } = active[i];
      while (from + counts[i] < note.units.length && note.units[from + counts[i]].height <= available + 0.5) {
        available -= note.units[from + counts[i]].height;
        counts[i]++;
      }
    }
    const segments = active.map((entry, i) => ({ ...entry, to: entry.from + counts[i], height: heightBetween(entry.note, entry.from, entry.from + counts[i]) }));
    const noteHeight = segments.reduce((total, segment) => total + segment.height, 0);
    if (noteHeight > contentHeight + 0.5) throw new Error("脚注中的不可分割内容超过页面高度");
    let y = contentHeight - noteHeight;
    for (const segment of segments) { segment.top = y; y += segment.height; }
    pending = [...segments.filter(segment => segment.to < segment.note.units.length).map(segment => ({ note: segment.note, from: segment.to })), ...deferred];
    pages.push({ start, end: index, bodyHeight: flowHeight, segments, explicit });
  }
  // A trailing explicit break preserves the existing empty final page.
  if (pages.at(-1)?.explicit) pages.push({ start: index, end: index, bodyHeight: 0, segments: [], explicit: false });
  return pages.length ? pages : [{ start: 0, end: 0, bodyHeight: 0, segments: [], explicit: false }];
}
