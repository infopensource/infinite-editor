export function readScrollProgress(element) {
  const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
  return maximum > 0 ? Math.max(0, Math.min(1, element.scrollTop / maximum)) : 0;
}

// Both virtualized source lines and rich pagination change height after mount.
// Keep the requested progress until layout settles; user input takes over at once.
export function restoreScrollProgress(element, progress, ready = () => true, anchorTop = () => null, scope = null) {
  if (!Number.isFinite(progress)) return () => {};
  const ratio = Math.max(0, Math.min(1, progress));
  const task = scope?.task('scroll-restore');
  let frame = 0;
  let previousMaximum = -1;
  let previousTarget = -1;
  let stableFrames = 0;
  let active = true;
  let remainingFrames = 120;
  const events = ["wheel", "touchstart", "pointerdown", "mousedown", "keydown", "beforeinput"];
  const cancel = () => {
    if (!active) return;
    active = false;
    cancelAnimationFrame(frame);
    clearTimeout(timeout);
    observer?.disconnect();
    for (const event of events) element.removeEventListener(event, cancel, true);
    task?.finish();
  };
  const schedule = () => {
    if (active && !frame) frame = requestAnimationFrame(restore);
  };
  // Pagination may await fonts, math or several cooperative work slices.
  // Its state changes wake restoration without measuring on every idle frame.
  const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(schedule);
  observer?.observe(element, { subtree: true, attributes: true, attributeFilter: ["data-pagination-state"] });
  const timeout = setTimeout(cancel, 30_000);
  const restore = () => {
    frame = 0;
    if (!active) return;
    if (!element.isConnected) return cancel();
    if (--remainingFrames < 0) return cancel();
    if (!ready()) {
      stableFrames = 0;
      if (!observer) schedule();
      return;
    }
    const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
    const anchor = anchorTop();
    const target = Math.max(0, Math.min(maximum, Number.isFinite(anchor) ? anchor : ratio * maximum));
    if (Math.abs(element.scrollTop - target) > 0.5) element.scrollTop = target;
    stableFrames = maximum === previousMaximum && Math.abs(target - previousTarget) < 1
      ? stableFrames + 1 : 0;
    previousMaximum = maximum;
    previousTarget = target;
    if (stableFrames >= 3) cancel();
    else schedule();
  };
  for (const event of events) element.addEventListener(event, cancel, { passive: true, capture: true });
  task?.cleanup(cancel);
  schedule();
  return cancel;
}

// At either boundary preserve the boundary itself. Everywhere else use a
// source position so page gaps, tables and different wrapping cannot drift.
export function isScrollBoundary(element) {
  const maximum = Math.max(0, element.scrollHeight - element.clientHeight);
  return element.scrollTop <= 1 || element.scrollTop >= maximum - 1;
}

export function sourceScrollAnchor(view) {
  if (isScrollBoundary(view.scrollDOM)) return null;
  const bounds = view.scrollDOM.getBoundingClientRect();
  const content = view.contentDOM.getBoundingClientRect();
  const source = view.posAtCoords({ x: Math.max(bounds.left, content.left) + 8, y: bounds.top + 1 }, false);
  const top = view.coordsAtPos(source)?.top ?? view.documentTop + view.lineBlockAt(source).top;
  return { source, offset: top - bounds.top };
}

export function sourceAnchorScrollTop(view, anchor) {
  if (!anchor) return null;
  const source = Math.max(0, Math.min(view.state.doc.length, anchor.source));
  const top = view.coordsAtPos(source)?.top ?? view.documentTop + view.lineBlockAt(source).top;
  return anchorScrollTop(view.scrollDOM, top, anchor.offset);
}

export function anchorScrollTop(element, viewportTop, offset) {
  const bounds = element.getBoundingClientRect();
  // The rich viewport itself is transformed by document zoom. Geometry is in
  // screen pixels, while scrollTop stays in the viewport's unscaled CSS pixels.
  const scale = bounds.height / element.offsetHeight || 1;
  return element.scrollTop + (viewportTop - bounds.top - offset) / scale;
}
