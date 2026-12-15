import { Plugin } from 'prosemirror-state';
import { DOMSerializer, Fragment, Slice } from 'prosemirror-model';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { readTable, selectedTable, tableAt, TableSelection, rectangle, setCellSelection, normalizeTable, cellCaret, limitCellTextSelection } from './state.js';
import { applyTableDimensions, canEditTable, parseTableRibbonCommand, tableRibbonContext, tableCommand, tableTab, moveTable, tablePageBreakRow } from './commands.js';
import { resizeColumns } from './model.js';
import { readHtmlTable } from './html.js';
import { openTableLayoutDialog, populateTableMenu } from './menu.js';

const tools = new WeakMap();
export const tableToolsFor = view => tools.get(view);

const cellElement = node => (node?.nodeType === 1 ? node : node?.parentElement)?.closest('td,th');

function targetCell(view, target) {
  const element = target?.closest?.('td,th');
  if (!element || !view.dom.contains(element) || element.closest('.infinite-pm-page-gap')) return null;
  const position = view.posAtDOM(element, 0);
  const context = tableAt(view.state.doc, position);
  if (!context) return null;
  const model = readTable(context.node, context.pos);
  const item = model.cells.find(item => position === item.pos + 1 || position > item.pos && position < item.pos + view.state.doc.nodeAt(item.pos).nodeSize);
  return item ? { model, item } : null;
}

class TableTools {
  constructor(view) {
    this.view = view; this.engaged = false; this.frame = 0; this.disposed = false;
    this.document = view.dom.ownerDocument; this.window = this.document.defaultView;
    this.overlay = this.document.createElement('div'); this.overlay.className = 'infinite-table-tools'; this.overlay.contentEditable = 'false'; this.overlay.hidden = true;
    this.menu = this.document.createElement('div'); this.menu.className = 'infinite-table-menu'; this.menu.hidden = true; this.menu.setAttribute('role', 'menu');
    this.document.body.append(this.overlay, this.menu);
    this.listen = [];
    const on = (target, type, callback, options) => { target.addEventListener(type, callback, options); this.listen.push(() => target.removeEventListener(type, callback, options)); };
    on(this.document, 'pointerdown', event => {
      const own = this.overlay.contains(event.target) || this.menu.contains(event.target);
      if (!own && !this.menuTrigger?.contains(event.target)) this.closeMenu();
      if (view.dom.contains(event.target)) this.engaged = !!event.target.closest('table');
      else if (!own && !event.target.closest('.ribbon-panel, .tabs-row')) this.engaged = false;
      this.schedule();
    }, true);
    on(this.document, 'focusin', event => {
      if (view.dom.contains(event.target)) this.engaged = !!selectedTable(view.state);
      else if (!this.menu.contains(event.target) && !this.overlay.contains(event.target) && !event.target.closest('.ribbon-panel')) { this.engaged = false; this.closeMenu(); }
      this.schedule();
    });
    on(view.dom, 'focusout', () => this.window.queueMicrotask(() => {
      if (!view.hasFocus() && !this.menu.contains(this.document.activeElement) && !this.document.activeElement?.closest('.ribbon-panel')) { this.engaged = false; this.closeMenu(); }
      this.schedule();
    }));
    on(this.window, 'blur', () => { this.cancelGesture(); this.engaged = false; this.closeMenu(); this.schedule(); });
    on(this.window, 'scroll', () => this.schedule(), true);
    on(this.window, 'resize', () => this.schedule());
    on(this.document, 'selectionchange', () => this.limitNativeSelection());
    on(this.document, 'pointermove', event => this.pointerMove(event));
    on(this.document, 'pointerup', () => this.finishGesture());
    on(this.document, 'pointercancel', () => this.cancelGesture());
    on(this.document, 'keydown', event => {
      if (event.key !== 'Escape') return;
      this.cancelGesture();
      if (!this.menu.hidden) { event.preventDefault(); this.closeMenu(true); }
      this.schedule();
    });
    on(this.overlay, 'pointerdown', event => this.toolDown(event));
    on(this.overlay, 'click', event => { if (event.detail === 0) this.activate(event.target.closest('button')); });
    on(this.overlay, 'keydown', event => {
      const boundary = event.target.dataset.resize;
      if (boundary !== undefined && ['ArrowLeft', 'ArrowRight'].includes(event.key)) { event.preventDefault(); this.run('resize', { boundary: +boundary, delta: event.key === 'ArrowLeft' ? -1 : 1 }); }
    });
    on(this.menu, 'pointerdown', event => { if (event.target.closest('button')) event.preventDefault(); });
    on(this.menu, 'click', event => {
      const button = event.target.closest('[data-table-command]');
      if (!button || button.disabled) return;
      const action = button.dataset.tableCommand;
      if (action === 'delete-menu') {
        const bounds = this.menu.getBoundingClientRect();
        this.showMenu('delete', bounds.left, bounds.top);
      } else if (action === 'layout') {
        this.openLayout();
      } else {
        this.closeMenu();
        this.run(action);
      }
    });
    on(this.menu, 'keydown', event => {
      if (event.key === 'Tab') {
        this.closeMenu(true);
        return;
      }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      const items = [...this.menu.querySelectorAll('button:not(:disabled)')];
      const index = items.indexOf(this.document.activeElement);
      const step = event.key === 'ArrowUp' ? -1 : 1;
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : (index + step + items.length) % items.length;
      event.preventDefault();
      items[next]?.focus();
    });
    if (this.window.ResizeObserver) { this.resizeObserver = new this.window.ResizeObserver(() => this.schedule()); this.resizeObserver.observe(view.dom); }
    this.observer = new this.window.MutationObserver(() => this.schedule()); this.observer.observe(view.dom, { childList: true, subtree: true });
    this.ribbonRoot = view.dom.closest('.word-shell');
    if (this.ribbonRoot) {
      this.ribbonObserver = new this.window.MutationObserver(records => {
        const ribbonChanged = records.some(({ target, addedNodes }) => target.closest?.('.ribbon-panel')
          || [...addedNodes].some(node => node.matches?.('.ribbon-panel')));
        if (ribbonChanged) this.updateRibbon(this.view.state);
      });
      this.ribbonObserver.observe(this.ribbonRoot, { childList: true, subtree: true });
      this.updateRibbon(view.state);
    }
    this.schedule();
  }
  limitNativeSelection() {
    const { view } = this;
    if (!view.editable || view.composing || !view.hasFocus()) return;
    const native = this.document.getSelection();
    if (!native?.anchorNode || !native.focusNode || native.isCollapsed) return;
    const cell = cellElement(native.anchorNode);
    if (!cell || !view.dom.contains(cell) || cellElement(native.focusNode) === cell) return;
    const { doc } = view.state;
    const anchor = view.posAtDOM(native.anchorNode, native.anchorOffset);
    const head = view.dom.contains(native.focusNode)
      ? view.posAtDOM(native.focusNode, native.focusOffset)
      : (native.anchorNode.compareDocumentPosition(native.focusNode) & this.window.Node.DOCUMENT_POSITION_PRECEDING)
        ? 0 : doc.content.size;
    const limited = limitCellTextSelection(doc.resolve(anchor), doc.resolve(head));
    if (!limited) return;
    // Chromium may defer ProseMirror's DOM update while a mouse drag is active.
    const { node, offset } = view.domAtPos(limited.head);
    native.extend(node, offset);
  }
  run(name, value) { const changed = tableCommand(name, value)(this.view.state, transaction => this.view.dispatch(transaction)); this.view.focus(); this.schedule(); return changed; }
  schedule() { if (!this.disposed && !this.frame) this.frame = this.window.requestAnimationFrame(() => { this.frame = 0; this.render(); }); }
  update(previous) {
    if (previous.doc !== this.view.state.doc || !previous.selection.eq(this.view.state.selection)) {
      if (!this.menu.hidden) this.closeMenu();
      if (this.view.hasFocus()) this.engaged = !!selectedTable(this.view.state);
      this.updateRibbon(this.view.state);
    }
    if (previous.doc !== this.view.state.doc && this.gesture && this.gesture.doc !== this.view.state.doc) this.cancelGesture();
    this.schedule();
  }
  updateRibbon(state) {
    const bridge = this.ribbonRoot?.querySelector('#table-context-bridge');
    if (bridge) {
      const active = String(!!state && !!selectedTable(state));
      if (bridge.value !== active) {
        bridge.value = active;
        bridge.dispatchEvent(new this.window.Event('input', { bubbles: true }));
      }
    }
    const ribbon = this.ribbonRoot?.querySelector('.ribbon-panel');
    const buttons = ribbon?.querySelectorAll('[data-table-ribbon-command]');
    if (!buttons?.length) return;
    const context = state && tableRibbonContext(state);
    const uniformCellValue = (field, fallback) => {
      const cells = context?.cells ?? [];
      const value = cells[0]?.[field] ?? fallback;
      return cells.every(cell => (cell[field] ?? fallback) === value) ? value : '';
    };
    const align = uniformCellValue('align', 'left');
    for (const button of buttons) {
      const { action, value } = parseTableRibbonCommand(button.dataset.tableRibbonCommand);
      button.disabled = !canEditTable(context, action);
      if (button === this.menuTrigger && button.disabled) this.closeMenu();
      if (!button.hasAttribute('aria-pressed')) continue;
      const pressed = !button.disabled && (action === 'align' ? align === value
        : action === 'page-break' ? context.model.pageBreaks[tablePageBreakRow(context)] : context.model[action]);
      button.setAttribute('aria-pressed', String(!!pressed));
      button.classList.toggle('active', !!pressed);
    }
    for (const input of ribbon.querySelectorAll('[data-table-ribbon-field]')) {
      const field = input.dataset.tableRibbonField;
      input.disabled = !context?.cells.length;
      if (field === 'valign') input.value = context ? uniformCellValue(field, 'top') : '';
      if (field === 'borders') input.value = context?.model.borders ?? 'all';
      if (field === 'fill') input.value = uniformCellValue(field, '') || '#ffffff';
    }
  }
  render() {
    const { view } = this, context = selectedTable(view.state);
    const editing = this.engaged && view.editable && context && (view.hasFocus() || this.menu.contains(this.document.activeElement) || this.document.activeElement?.closest('.ribbon-panel') || this.gesture);
    this.overlay.hidden = !editing;
    if (!editing) { this.closeMenu(); this.overlay.replaceChildren(); return; }
    this.copyTheme(this.overlay);
    const table = view.nodeDOM(context.pos); if (!(table instanceof this.window.HTMLElement)) return;
    const bounds = table.getBoundingClientRect(), surface = view.dom.closest('.editor-surface')?.getBoundingClientRect() || { top: 0, left: 0, right: this.window.innerWidth, bottom: this.window.innerHeight };
    const fragment = this.document.createDocumentFragment();
    const add = (label, text, x, y, width, height, dataset, className = '') => {
      if (y + height < surface.top || y < surface.top || y + height > surface.bottom || x < surface.left || x + width > surface.right) return;
      const button = this.document.createElement('button'); button.type = 'button'; button.className = `infinite-table-tool ${className}`; button.textContent = text; button.title = label; button.setAttribute('aria-label', label);
      Object.assign(button.dataset, dataset); Object.assign(button.style, { left: `${x}px`, top: `${y}px`, width: `${width}px`, height: `${height}px` }); fragment.append(button); return button;
    };
    add('点击全选表格；长按后拖动移动', '✥', bounds.left - 25, bounds.top - 25, 21, 21, { tableSelect: 'all' }, 'infinite-table-handle');
    const rows = [...table.querySelectorAll(':scope > tbody > tr')].filter(row => !row.classList.contains('infinite-pm-table-gap'));
    const model = context.model;
    let x = bounds.left;
    model.widths.forEach((width, c) => {
      const pixels = bounds.width * width / 100;
      add(`选择第 ${c + 1} 列`, String.fromCharCode(65 + c), x, bounds.top - 23, pixels, 20, { tableCol: String(c) }, 'infinite-table-col');
      add(`在第 ${c + 1} 列前插入一列`, '+', x - 8, bounds.top - 42, 17, 17, { tableAddCol: String(c) }, 'infinite-table-plus');
      if (c < model.cols - 1) add(`调整第 ${c + 1} 列宽度`, '', x + pixels - 4, Math.max(bounds.top, surface.top), 8, Math.min(bounds.bottom, surface.bottom) - Math.max(bounds.top, surface.top), { resize: String(c) }, 'infinite-table-resize');
      x += pixels;
    });
    add('在表格末尾插入一列', '+', bounds.right - 8, bounds.top - 42, 17, 17, { tableAddCol: String(model.cols) }, 'infinite-table-plus');
    rows.forEach((row, r) => {
      const rect = row.getBoundingClientRect();
      const top = Math.max(rect.top, surface.top), height = Math.min(rect.bottom, surface.bottom) - top;
      const marked = model.pageBreaks[r];
      if (height > 0) add(`选择第 ${r + 1} 行${marked ? '（行前分页）' : ''}`,
        marked ? `↥${r + 1}` : String(r + 1), bounds.left - 25, top, 21, height,
        { tableRow: String(r) }, 'infinite-table-row');
      add(`在第 ${r + 1} 行前插入一行`, '+', bounds.left - 43, rect.top - 8, 17, 17, { tableAddRow: String(r) }, 'infinite-table-plus');
    });
    add('在表格末尾插入一行', '+', bounds.left - 43, bounds.bottom - 8, 17, 17, { tableAddRow: String(model.rows) }, 'infinite-table-plus');
    this.overlay.replaceChildren(fragment);
  }
  selectTool(button) {
    const context = selectedTable(this.view.state); if (!context) return null;
    const { model } = context;
    let cells;
    if (button.dataset.tableSelect) cells = model.cells;
    else if (button.dataset.tableRow !== undefined) { const r = +button.dataset.tableRow; cells = model.cells.filter(item => item.r <= r && item.r + item.rs > r); }
    else if (button.dataset.tableCol !== undefined) { const c = +button.dataset.tableCol; cells = model.cells.filter(item => item.c <= c && item.c + item.cs > c); }
    if (cells?.length) setCellSelection(this.view, model, cells);
    return context;
  }
  activate(button) {
    if (!button) return;
    const context = this.selectTool(button); if (!context) return;
    if (button.dataset.tableAddRow !== undefined) {
      const at = +button.dataset.tableAddRow, item = context.model.cells.find(item => item.r === Math.min(at, context.model.rows - 1)) || context.model.cells.at(-1);
      setCellSelection(this.view, context.model, [item]); this.run(at === context.model.rows ? 'row-after' : 'row-before');
    } else if (button.dataset.tableAddCol !== undefined) {
      const at = +button.dataset.tableAddCol, item = context.model.cells.find(item => item.c === Math.min(at, context.model.cols - 1)) || context.model.cells.at(-1);
      setCellSelection(this.view, context.model, [item]); this.run(at === context.model.cols ? 'col-after' : 'col-before');
    }
  }
  toolDown(event) {
    const button = event.target.closest('button'); if (!button || event.button !== 0) return;
    event.preventDefault(); this.closeMenu(); this.engaged = true;
    const context = selectedTable(this.view.state); if (!context) return;
    if (button.dataset.resize !== undefined) {
      this.gesture = { kind: 'resize', doc: this.view.state.doc, pos: context.pos, model: context.model, boundary: +button.dataset.resize, x: event.clientX, width: this.view.nodeDOM(context.pos).getBoundingClientRect().width, delta: 0 };
      this.overlay.setPointerCapture?.(event.pointerId);
    } else {
      this.activate(button);
      if (button.dataset.tableSelect) {
        this.gesture = { kind: 'hold', doc: this.view.state.doc, pos: context.pos, x: event.clientX, y: event.clientY };
        this.gesture.timer = this.window.setTimeout(() => {
          if (!this.gesture || this.gesture.kind !== 'hold') return;
          this.gesture.kind = 'move';
          this.ghost = this.document.createElement('div'); this.ghost.className = 'infinite-table-moving-ghost'; this.ghost.textContent = '▦ 移动表格';
          this.marker = this.document.createElement('div'); this.marker.className = 'infinite-table-drop-marker'; this.marker.hidden = true; this.document.body.append(this.ghost, this.marker);
          this.view.nodeDOM(context.pos)?.classList.add('infinite-table-moving'); this.pointerMove(event);
        }, 380);
        this.overlay.setPointerCapture?.(event.pointerId);
      }
    }
  }
  pointerMove(event) {
    const gesture = this.gesture; if (!gesture) return;
    if (gesture.kind === 'hold') {
      if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 7) this.cancelGesture();
    } else if (gesture.kind === 'resize') {
      gesture.delta = (event.clientX - gesture.x) / gesture.width * 100;
      const model = { ...gesture.model, widths: [...gesture.model.widths], widthsMm: [...gesture.model.widthsMm] };
      resizeColumns(model, gesture.boundary, gesture.delta);
      this.paintColumnWidths(this.view.nodeDOM(gesture.pos), model);
    } else if (gesture.kind === 'move') {
      Object.assign(this.ghost.style, { left: `${event.clientX + 12}px`, top: `${event.clientY - 30}px` });
      const rect = this.view.dom.getBoundingClientRect();
      if (event.clientX < rect.left - 35 || event.clientX > rect.right + 35) { gesture.to = null; this.marker.hidden = true; return; }
      const candidates = [];
      this.view.state.doc.forEach((node, pos) => {
        const element = this.view.nodeDOM(pos), bounds = element?.getBoundingClientRect();
        if (!bounds) return;
        candidates.push({ pos, y: bounds.top }, { pos: pos + node.nodeSize, y: bounds.bottom });
      });
      const target = candidates.filter(item => item.pos < gesture.pos || item.pos > gesture.pos + this.view.state.doc.nodeAt(gesture.pos).nodeSize).sort((a, b) => Math.abs(a.y - event.clientY) - Math.abs(b.y - event.clientY))[0];
      gesture.to = target?.pos ?? null; this.marker.hidden = !target;
      if (target) Object.assign(this.marker.style, { left: `${rect.left}px`, top: `${target.y}px`, width: `${rect.width}px` });
      const scroll = this.view.dom.closest('.editor-surface');
      if (scroll) { const box = scroll.getBoundingClientRect(); if (event.clientY < box.top + 35) scroll.scrollTop -= 15; else if (event.clientY > box.bottom - 35) scroll.scrollTop += 15; }
    }
  }
  finishGesture(cancel = false) {
    const gesture = this.gesture; if (!gesture) return;
    this.gesture = null; this.window.clearTimeout(gesture.timer);
    this.ghost?.remove(); this.marker?.remove(); this.ghost = this.marker = null;
    const table = this.view.nodeDOM(gesture.pos); table?.classList.remove('infinite-table-moving');
    if (gesture.kind === 'resize') {
      this.paintColumnWidths(table, gesture.model);
      if (!cancel && gesture.delta && this.view.state.doc === gesture.doc) this.run('resize', { boundary: gesture.boundary, delta: gesture.delta });
    } else if (!cancel && gesture.kind === 'move' && gesture.to !== null && this.view.state.doc === gesture.doc) moveTable(this.view.state, transaction => this.view.dispatch(transaction), gesture.pos, gesture.to);
    this.schedule();
  }
  cancelGesture() { this.finishGesture(true); }
  paintColumnWidths(table, model) {
    const { widths, widthsMm } = model;
    table?.querySelectorAll(':scope > colgroup > col').forEach((column, c) => {
      column.style.width = widthsMm.length ? `${widthsMm[c]}mm` : `${widths[c]}%`;
    });
  }
  copyTheme(target) {
    const theme = this.window.getComputedStyle(this.view.dom);
    for (const name of ['--ie-accent', '--ie-accent-background', '--ie-accent-text', '--ie-panel-background', '--ie-panel-border', '--ie-chrome-text', '--ie-muted-text', '--ie-chrome-hover']) {
      const value = theme.getPropertyValue(name);
      if (value) target.style.setProperty(name, value);
    }
  }
  closeMenu(restoreFocus = false) {
    const trigger = this.menuTrigger;
    trigger?.setAttribute('aria-expanded', 'false');
    this.menuTrigger = null;
    this.menu.hidden = true;
    if (restoreFocus) {
      if (trigger?.isConnected && !trigger.disabled) trigger.focus({ preventScroll: true });
      else this.view.focus();
    }
  }
  showMenu(kind, x, y, trigger = null) {
    const context = tableRibbonContext(this.view.state);
    if (!context || !this.view.editable) return false;
    this.closeMenu();
    this.engaged = true;
    this.menuTrigger = trigger;
    trigger?.setAttribute('aria-expanded', 'true');
    populateTableMenu(this.menu, context, kind);
    this.copyTheme(this.menu);
    this.menu.hidden = false;
    this.menu.style.left = `${Math.max(8, Math.min(x, this.window.innerWidth - this.menu.offsetWidth - 8))}px`;
    this.menu.style.top = `${Math.max(8, Math.min(y, this.window.innerHeight - this.menu.offsetHeight - 8))}px`;
    this.menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    this.schedule();
    return true;
  }
  openDeleteMenu() {
    const trigger = this.ribbonRoot?.querySelector('[data-table-ribbon-command="table_edit:delete-menu"]');
    if (!trigger || trigger.disabled) return false;
    if (this.menuTrigger === trigger) { this.closeMenu(true); return true; }
    const bounds = trigger.getBoundingClientRect();
    return this.showMenu('delete', bounds.left, bounds.bottom + 5, trigger);
  }
  openLayout() {
    const { view } = this;
    const { doc } = view.state;
    const context = tableRibbonContext(view.state);
    if (!context || this.layoutDialog || !view.editable) return false;
    const table = view.nodeDOM(context.pos);
    if (!table) return false;
    const measuredWidthMm = parseFloat(this.window.getComputedStyle(table).width) * 25.4 / 96;
    this.closeMenu();
    this.layoutDialog = openTableLayoutDialog(this.document, context, {
      apply: changes => {
        if (this.disposed || view.state.doc !== doc) return;
        applyTableDimensions(view.state, transaction => view.dispatch(transaction), context, { ...changes, measuredWidthMm });
      },
      onClose: () => {
        this.layoutDialog = null;
        if (!this.disposed) view.focus();
      },
    });
    this.copyTheme(this.layoutDialog);
    return true;
  }
  contextMenu(event, target) {
    event.preventDefault(); this.engaged = true;
    const selected = selectedTable(this.view.state);
    if (!selected || selected.pos !== target.model.pos || !selected.cells.some(item => item.pos === target.item.pos)) setCellSelection(this.view, target.model, [target.item]);
    const bounds = this.view.nodeDOM(target.item.pos)?.getBoundingClientRect();
    this.showMenu('context', event.clientX || bounds?.left || 0, event.clientY || bounds?.bottom || 0);
  }
  destroy() {
    this.cancelGesture(); this.disposed = true;
    this.closeMenu();
    this.layoutDialog?.close();
    this.ribbonObserver?.disconnect();
    this.updateRibbon(null);
    if (this.frame) this.window.cancelAnimationFrame(this.frame);
    this.listen.forEach(remove => remove()); this.observer.disconnect(); this.resizeObserver?.disconnect(); this.overlay.remove(); this.menu.remove();
  }
}

export function tableEditingPlugin() {
  return new Plugin({
    props: {
      attributes(state) {
        return state.selection instanceof TableSelection ? { class: 'infinite-table-cell-selection' } : null;
      },
      transformPastedHTML(html, view) {
        if (!/<table(?=[\s>])/i.test(html)) return html;
        const document = view.dom.ownerDocument;
        const template = document.createElement('template');
        template.innerHTML = html;
        const serializer = DOMSerializer.fromSchema(view.state.schema);
        for (const original of template.content.querySelectorAll('table')) {
          if (original.parentElement?.closest('table')) continue;
          const table = readHtmlTable(original.outerHTML, view.state.schema);
          if (!table) continue;
          const replacement = serializer.serializeNode(table, { document });
          if (original.dataset.pmSlice) replacement.dataset.pmSlice = original.dataset.pmSlice;
          original.replaceWith(replacement);
        }
        return template.innerHTML;
      },
      transformPasted(slice) {
        const visit = node => node.type.name === 'table' ? normalizeTable(node) : node.isLeaf ? node : node.copy(Fragment.fromArray(Array.from({ length: node.childCount }, (_, index) => visit(node.child(index)))));
        return new Slice(Fragment.fromArray(Array.from({ length: slice.content.childCount }, (_, index) => visit(slice.content.child(index)))), slice.openStart, slice.openEnd);
      },
      decorations(state) {
        if (!(state.selection instanceof TableSelection)) return null;
        return DecorationSet.create(state.doc, state.selection.cells.map(pos => Decoration.node(pos, pos + state.doc.nodeAt(pos).nodeSize, { class: 'infinite-table-selected-cell' })));
      },
      handleDOMEvents: {
        mousedown(view, event) {
          const target = targetCell(view, event.target); if (!target || event.button !== 0) return false;
          const helper = tools.get(view); if (helper) { helper.engaged = true; helper.schedule(); }
          const { model, item } = target, selected = selectedTable(view.state);
          if (event.ctrlKey || event.metaKey) {
            event.preventDefault(); const cells = selected?.pos === model.pos ? [...selected.cells] : [];
            const index = cells.findIndex(cell => cell.pos === item.pos); if (index >= 0) cells.splice(index, 1); else cells.push(item);
            setCellSelection(view, model, cells, item.pos); return true;
          }
          if (event.shiftKey) {
            event.preventDefault();
            const anchorPos = view.state.selection instanceof TableSelection ? view.state.selection.anchorCell : helper?.anchor?.tablePos === model.pos ? helper.anchor.cellPos : selected?.cells[0]?.pos;
            const anchor = model.cells.find(cell => cell.pos === anchorPos) || item;
            setCellSelection(view, model, rectangle(model, anchor, item), anchor.pos); return true;
          }
          if (helper) helper.anchor = { tablePos: model.pos, cellPos: item.pos };
          if (view.state.selection instanceof TableSelection) view.dispatch(view.state.tr.setSelection(cellCaret(view.state.doc, item.pos)));
          return false;
        },
        contextmenu(view, event) { const target = targetCell(view, event.target); if (!target) return false; tools.get(view)?.contextMenu(event, target); return true; },
      },
      createSelectionBetween(view, $anchor, $head) {
        const selection = view.state.selection;
        if (selection instanceof TableSelection && selection.anchor === $anchor.pos && selection.head === $head.pos) return selection;
        return view.composing ? null : limitCellTextSelection($anchor, $head);
      },
      handleKeyDown(view, event) {
        if (event.isComposing || event.keyCode === 229) return false;
        if (event.key === 'Tab' && selectedTable(view.state)) { event.preventDefault(); return tableTab(event.shiftKey ? -1 : 1)(view.state, transaction => view.dispatch(transaction)); }
        if ((event.key === 'Delete' || event.key === 'Backspace') && view.state.selection instanceof TableSelection) { event.preventDefault(); return tableCommand('clear')(view.state, transaction => view.dispatch(transaction)); }
        if (event.key === 'Escape' && view.state.selection instanceof TableSelection) { view.dispatch(view.state.tr.setSelection(cellCaret(view.state.doc, view.state.selection.anchorCell))); return true; }
        return false;
      },
    },
    view(view) { const helper = new TableTools(view); tools.set(view, helper); return { update: (_view, previous) => helper.update(previous), destroy: () => { helper.destroy(); tools.delete(view); } }; },
  });
}
