import { Plugin, TextSelection } from 'prosemirror-state';

// Native caret changes can precede the asynchronous selectionchange event.
// Synchronize before operations that replace the selection or redraw the DOM.
export function flushNativeSelection(view) {
  if (view.hasFocus() && !view.composing) {
    view.domObserver.forceFlush();
    view.domObserver.flush();
    // A redraw may already have recorded the native caret in the observer
    // while the model still holds the previous text range.
    const selection = view.state.selection;
    const native = view.dom.ownerDocument.getSelection();
    if (selection instanceof TextSelection && !selection.empty && native?.isCollapsed
      && native.focusNode?.nodeType === Node.TEXT_NODE && view.dom.contains(native.focusNode)
      && !native.focusNode.parentElement.closest('[contenteditable="false"]')) {
      const position = view.state.doc.resolve(view.posAtDOM(native.focusNode, native.focusOffset));
      if (position.parent.inlineContent) {
        view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, position.pos)));
      }
    }
  }
}

// Scroll the model selection into view without stealing focus from external
// controls such as the title-bar search input.
export function scrollSelectionIntoView(view) {
  const selection = view.state.selection;
  if (!selection) return;
  const start = view.coordsAtPos(selection.from, 1);
  const end = selection.empty ? start : view.coordsAtPos(selection.to, -1);
  const targetTop = Math.min(start.top, end.top);
  const targetBottom = Math.max(start.bottom, end.bottom);
  const targetLeft = Math.min(start.left, end.left);
  const targetRight = Math.max(start.right, end.right);
  if (!targetTop && !targetBottom && !targetLeft && !targetRight) return;

  const scroller = view.dom.closest('.editor-surface');
  if (scroller) {
    if (!scroller.clientHeight && !scroller.clientWidth) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const style = getComputedStyle(scroller);
    const scaleY = scrollerRect.height / (parseFloat(style.height) || scroller.offsetHeight) || 1;
    const scaleX = scrollerRect.width / (parseFloat(style.width) || scroller.offsetWidth) || 1;
    const ruler = scroller.querySelector(':scope > .page-ruler-sticky');
    const rulerBottom = ruler ? ruler.getBoundingClientRect().bottom : scrollerRect.top;
    const visibleTop = Math.max(scrollerRect.top, rulerBottom);
    const visibleBottom = scrollerRect.top + scroller.clientHeight * scaleY;
    if (visibleBottom > visibleTop) {
      const marginY = Math.min(24 * scaleY, (visibleBottom - visibleTop) / 4);
      if (targetTop < visibleTop + marginY || targetBottom > visibleBottom - marginY) {
        scroller.scrollTop += ((targetTop + targetBottom) / 2 - (visibleTop + visibleBottom) / 2) / scaleY;
      }
    }
    if (scroller.scrollWidth > scroller.clientWidth) {
      const visibleLeft = scrollerRect.left;
      const visibleRight = scrollerRect.left + scroller.clientWidth * scaleX;
      const marginX = Math.min(24 * scaleX, (visibleRight - visibleLeft) / 4);
      if (targetLeft < visibleLeft + marginX || targetRight > visibleRight - marginX) {
        scroller.scrollLeft += ((targetLeft + targetRight) / 2 - (visibleLeft + visibleRight) / 2) / scaleX;
      }
    }
    return;
  }

  const win = view.dom.ownerDocument.defaultView;
  if (!win) return;
  const height = win.innerHeight || 0;
  const width = win.innerWidth || 0;
  const marginY = Math.min(24, height / 4);
  const marginX = Math.min(24, width / 4);
  const dx = targetLeft < marginX || targetRight > width - marginX
    ? (targetLeft + targetRight) / 2 - width / 2
    : 0;
  const dy = targetTop < marginY || targetBottom > height - marginY
    ? (targetTop + targetBottom) / 2 - height / 2
    : 0;
  if (dx || dy) win.scrollBy(dx, dy);
}

// Paint text ranges ourselves: WebKit extends native cross-block highlights
// differently from the final line. The DOM selection still owns editing/copy.
export function selectionPlugin() {
  return new Plugin({
    view(view) {
      const host = view.dom.parentElement;
      const layer = document.createElement('div');
      layer.className = 'infinite-selection-layer';
      layer.setAttribute('aria-hidden', 'true');
      host.appendChild(layer);
      let frame = 0;
      let atomDocument, atomFrom, atomTo, atomExcluded, hasAtom = false;
      function paint() {
        frame = 0;
        layer.replaceChildren();
        view.dom.classList.remove('infinite-painted-selection');
        const selection = view.state.selection;
        if (!(selection instanceof TextSelection) || selection.empty) return;
        const excluded = selection.excludedFootnotes;
        // Atomic node views (math/images) own their selection appearance.
        if (atomDocument !== view.state.doc || atomFrom !== selection.from || atomTo !== selection.to || atomExcluded !== excluded) {
          atomDocument = view.state.doc;
          atomFrom = selection.from;
          atomTo = selection.to;
          atomExcluded = excluded;
          hasAtom = false;
          view.state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
            if (excluded?.has(pos)) return false;
            if (hasAtom) return false;
            if (node.isAtom && !node.isText && !['hard_break', 'footnote_reference'].includes(node.type.name)) hasAtom = true;
          });
        }
        if (hasAtom && !excluded) return;
        const origin = layer.getBoundingClientRect();
        const unscaledWidth = parseFloat(getComputedStyle(layer).width) || layer.offsetWidth;
        const scale = origin.width / unscaledWidth || 1;
        const lines = [];
        const metrics = new Map();
        const fragment = document.createDocumentFragment();
        function elementMetrics(element) {
          let info = metrics.get(element);
          if (!info) {
            let current = element;
            let style = getComputedStyle(current);
            let shifted = false;
            while (current && current !== view.dom) {
              const align = style.verticalAlign;
              const baseline = !align || align === 'baseline';
              if (!baseline) shifted = true;
              if (baseline && parseFloat(style.lineHeight) !== 0) break;
              current = current.parentElement;
              if (current) style = getComputedStyle(current);
            }
            const height = (parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.2) * scale;
            info = { height, shifted };
            metrics.set(element, info);
          }
          return info;
        }
        function measureText(textNode, from, to) {
          if (from === to) return;
          const range = document.createRange();
          range.setStart(textNode, from);
          range.setEnd(textNode, to);
          const element = textNode.parentElement;
          const { height, shifted } = elementMetrics(element);
          for (const rect of range.getClientRects()) {
            if (!rect.width || !rect.height || rect.bottom < 0 || rect.top > innerHeight) continue;
            const center = (rect.top + rect.bottom) / 2;
            let line = lines.find(line => {
              const overlap = Math.min(line.glyphBottom, rect.bottom) - Math.max(line.glyphTop, rect.top);
              return overlap > Math.min(line.glyphBottom - line.glyphTop, rect.height) * 0.4
                || Math.abs(line.center - center) < Math.min(height, line.height) / 3;
            });
            if (!line) {
              lines.push({
                center,
                height,
                glyphTop: rect.top,
                glyphBottom: rect.bottom,
                shifted,
                element,
                spans: [{ left: rect.left, right: rect.right }],
              });
              continue;
            }
            if (line.shifted && !shifted) {
              line.center = center;
              line.height = height;
              line.glyphTop = rect.top;
              line.glyphBottom = rect.bottom;
              line.shifted = false;
              line.element = element;
            } else if (!shifted) {
              if (height > line.height) {
                line.center = center;
                line.height = height;
                line.element = element;
              }
              line.glyphTop = Math.min(line.glyphTop, rect.top);
              line.glyphBottom = Math.max(line.glyphBottom, rect.bottom);
            } else {
              line.height = Math.max(line.height, height);
            }
            line.spans.push({ left: rect.left, right: rect.right });
          }
        }
        function neighborBaselineCenter(line) {
          const block = line.element?.closest('p, h1, h2, h3, h4, h5, h6, pre');
          if (!block) return null;
          const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
          let previous = null;
          let passed = false;
          let next = null;
          while (walker.nextNode()) {
            const node = walker.currentNode;
            if (line.element.contains(node)) {
              passed = true;
              continue;
            }
            if (!node.length || elementMetrics(node.parentElement).shifted) continue;
            if (!passed) previous = node;
            else {
              next = node;
              break;
            }
          }
          for (const [node, fromEnd] of [[previous, true], [next, false]]) {
            if (!node) continue;
            const text = node.nodeValue;
            const range = document.createRange();
            if (fromEnd) {
              const len = text.length;
              const start = len >= 2 && text.codePointAt(len - 2) > 0xffff ? len - 2 : len - 1;
              range.setStart(node, start);
              range.setEnd(node, len);
            } else {
              const end = text.codePointAt(0) > 0xffff ? 2 : 1;
              range.setStart(node, 0);
              range.setEnd(node, end);
            }
            const rect = [...range.getClientRects()].find(r => r.width > 0 && r.height > 0);
            if (!rect) continue;
            if (Math.min(line.glyphBottom, rect.bottom) > Math.max(line.glyphTop, rect.top)) {
              return (rect.top + rect.bottom) / 2;
            }
          }
          return null;
        }
        view.state.doc.nodesBetween(selection.from, selection.to, (node, pos) => {
          if (excluded?.has(pos)) return false;
          // Skip whole offscreen subtrees before creating ranges or reading
          // inline styles. Keep viewport-spanning paragraphs eligible.
          if (node.isBlock) {
            const dom = view.nodeDOM(pos);
            if (dom instanceof Element) {
              const bounds = dom.getBoundingClientRect();
              if (bounds.bottom < 0 || bounds.top > innerHeight) return false;
            }
          }
          // Footnote markers are atomic but are rendered as selectable text.
          // Keep painting their surrounding text across page gaps as well.
          if (node.type.name === 'footnote_reference') {
            const dom = view.nodeDOM(pos);
            if (dom) {
              const walker = document.createTreeWalker(dom, NodeFilter.SHOW_TEXT);
              while (walker.nextNode()) measureText(walker.currentNode, 0, walker.currentNode.length);
            }
            return false;
          }
          if (!node.isText) return;
          const start = view.domAtPos(Math.max(selection.from, pos), 1);
          const end = view.domAtPos(Math.min(selection.to, pos + node.nodeSize), -1);
          const range = document.createRange();
          range.setStart(start.node, start.offset);
          range.setEnd(end.node, end.offset);
          // domAtPos can return an element at a paragraph/mark boundary.
          // Measure text-only ranges: element rectangles can include line boxes
          // with different vertical metrics from the actual selected glyphs.
          const walker = document.createTreeWalker(range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
          const textNodes = [];
          if (range.commonAncestorContainer.nodeType === Node.TEXT_NODE) {
            textNodes.push(range.commonAncestorContainer);
          } else {
            while (walker.nextNode()) {
              if (range.intersectsNode(walker.currentNode)) textNodes.push(walker.currentNode);
            }
          }
          for (const textNode of textNodes) {
            measureText(textNode, textNode === start.node ? start.offset : 0,
              textNode === end.node ? end.offset : textNode.length);
          }
        });
        for (const line of lines) {
          if (!line.shifted) continue;
          const aligned = neighborBaselineCenter(line);
          if (aligned !== null) line.center = aligned;
        }
        lines.sort((a, b) => a.center - b.center);
        lines.forEach((line, index) => {
          const top = Math.max(line.center - line.height / 2,
            index ? (lines[index - 1].center + line.center) / 2 : -Infinity);
          const bottom = Math.min(line.center + line.height / 2,
            index + 1 < lines.length ? (lines[index + 1].center + line.center) / 2 : Infinity);
          const spans = [];
          for (const span of line.spans.sort((a, b) => a.left - b.left)) {
            const last = spans.at(-1);
            if (last && span.left <= last.right + 1) last.right = Math.max(last.right, span.right);
            else spans.push({ ...span });
          }
          for (const span of spans) {
            const block = document.createElement('div');
            block.style.cssText = `left:${(span.left - origin.left) / scale}px;top:${(top - origin.top) / scale}px;width:${(span.right - span.left) / scale}px;height:${(bottom - top) / scale}px`;
            fragment.appendChild(block);
          }
        });
        layer.appendChild(fragment);
        if (lines.length || excluded) view.dom.classList.add('infinite-painted-selection');
      }
      function schedule() { if (!frame) frame = requestAnimationFrame(paint); }
      window.addEventListener('scroll', schedule, true);
      window.addEventListener('resize', schedule);
      window.addEventListener('infinite-editor-zoom', schedule);
      document.fonts?.addEventListener('loadingdone', schedule);
      const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
      observer?.observe(view.dom);
      schedule();
      return {
        update: schedule,
        destroy() {
          cancelAnimationFrame(frame);
          observer?.disconnect();
          window.removeEventListener('scroll', schedule, true);
          window.removeEventListener('resize', schedule);
          window.removeEventListener('infinite-editor-zoom', schedule);
          document.fonts?.removeEventListener('loadingdone', schedule);
          view.dom.classList.remove('infinite-painted-selection');
          layer.remove();
        },
      };
    },
  });
}
