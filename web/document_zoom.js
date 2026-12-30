// Capture browser zoom before editor keymaps/native page zoom handle it.
// The existing slider remains the single bridge to the Dioxus zoom signal.
export function reconcileDocumentScroll(target = window) {
  const viewport = target.document.querySelector('.editor-surface:not(.markdown-mode)');
  if (!viewport) return;
  const page = viewport.querySelector('.infinite-pm-page');
  if (!page) return;
  const style = target.getComputedStyle(viewport);
  const surface = page.closest('.infinite-pm-surface');
  const surfaceStyle = surface ? target.getComputedStyle(surface) : null;
  // Use the new layout geometry, not a potentially stale overflow extent from
  // the previously transformed viewport (notably in desktop WebKit).
  const maximum = Math.max(0, page.offsetWidth
    + parseFloat(style.paddingLeft) + parseFloat(style.paddingRight)
    + (parseFloat(surfaceStyle?.paddingLeft) || 0)
    + (parseFloat(surfaceStyle?.paddingRight) || 0) - viewport.clientWidth);
  viewport.scrollLeft = Math.min(Math.max(0, viewport.scrollLeft), maximum);
}

export function installDocumentZoom(target = window) {
  const disposeFit = installDocumentFitWidth(target);
  let frame = 0;
  let pending = null;
  let wheelDelta = 0;
  let lastWheel = 0;
  let gestureStart = null;
  const slider = () => target.document.querySelector('.word-shell .zoom-slider');
  const enabled = input => input && !input.disabled
    && !target.document.querySelector('.editor-surface.markdown-mode');
  const current = input => pending ?? Number(input.value);
  const setZoom = (input, value) => {
    pending = Math.max(25, Math.min(200, value));
    if (frame) return;
    frame = target.requestAnimationFrame(() => {
      frame = 0;
      const value = pending;
      pending = null;
      if (!enabled(input) || !input.isConnected) return;
      input.value = String(value);
      input.dispatchEvent(new target.Event('input', { bubbles: true }));
    });
  };
  const zoomCommand = ({ detail }) => {
    const input = slider();
    if (enabled(input)) setZoom(input, detail === 'zoom_reset' ? 100 : current(input) + (detail === 'zoom_out' ? -10 : 10));
  };
  const keydown = event => {
    if (target.InfiniteShortcuts) return;
    const input = slider();
    if (!input || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return;
    const key = event.key;
    if (!['+', '=', '-', '_', '0'].includes(key)) return;
    event.preventDefault();
    event.stopPropagation();
    if (!enabled(input)) return;
    setZoom(input, key === '0' ? 100 : current(input) + (key === '-' || key === '_' ? -10 : 10));
  };
  const wheel = event => {
    const input = slider();
    if (!input || !event.ctrlKey) return;
    event.preventDefault();
    event.stopPropagation();
    if (!enabled(input)) { wheelDelta = 0; return; }
    // A WebKit gesture can also emit wheel events; do not apply it twice.
    if (gestureStart !== null) return;
    if (event.timeStamp - lastWheel > 200) wheelDelta = 0;
    lastWheel = event.timeStamp;
    wheelDelta += event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? target.innerHeight : 1);
    const steps = Math.trunc(wheelDelta / 40);
    if (!steps) return;
    wheelDelta -= steps * 40;
    setZoom(input, current(input) - steps * 10);
  };
  const gesture = event => {
    const input = slider();
    if (!input) return;
    event.preventDefault();
    event.stopPropagation();
    if (!enabled(input)) { gestureStart = null; return; }
    if (event.type === 'gesturestart') gestureStart = current(input);
    else if (event.type === 'gestureend') gestureStart = null;
    else if (gestureStart !== null && Number.isFinite(event.scale)) {
      setZoom(input, Math.round(gestureStart * event.scale / 10) * 10);
    }
  };
  target.addEventListener('infinite-zoom-command', zoomCommand);
  target.addEventListener('keydown', keydown, true);
  const reconcile = () => reconcileDocumentScroll(target);
  target.addEventListener('infinite-editor-zoom', reconcile);
  target.addEventListener('wheel', wheel, { capture: true, passive: false });
  for (const type of ['gesturestart', 'gesturechange', 'gestureend']) {
    target.addEventListener(type, gesture, { capture: true, passive: false });
  }
  return () => {
    disposeFit();
    target.cancelAnimationFrame(frame);
    target.removeEventListener('infinite-zoom-command', zoomCommand);
    target.removeEventListener('keydown', keydown, true);
    target.removeEventListener('infinite-editor-zoom', reconcile);
    target.removeEventListener('wheel', wheel, true);
    for (const type of ['gesturestart', 'gesturechange', 'gestureend']) target.removeEventListener(type, gesture, true);
  };
}

// Fit the fixed paper geometry, including its scroll-container gutters, without
// changing pagination or document formatting. Use an unscaled ancestor's width
// so observing a zoom update cannot feed back into the next fitted percentage.
export function installDocumentFitWidth(target = window) {
  let enabled = true;
  let frame = 0;
  let workspace = null;
  let page = null;
  const fit = () => {
    frame = 0;
    if (!enabled) return;
    const viewport = target.document.querySelector('.editor-surface:not(.markdown-mode)');
    const nextPage = viewport?.querySelector('.infinite-pm-surface .infinite-pm-page');
    const nextWorkspace = viewport?.closest('.document-workspace');
    if (nextWorkspace !== workspace || nextPage !== page) {
      resize?.disconnect();
      workspace = nextWorkspace;
      page = nextPage;
      if (workspace) resize?.observe(workspace);
      // Sidebars can resize without changing the workspace's outer width.
      if (workspace?.firstElementChild) resize?.observe(workspace.firstElementChild);
      if (page) resize?.observe(page);
    }
    const bridge = target.document.querySelector('.zoom-fit-bridge');
    if (!page || !workspace || !bridge || !page.offsetWidth) return;
    const surface = page.closest('.infinite-pm-surface');
    const surfaceStyle = target.getComputedStyle(surface);
    const viewportStyle = target.getComputedStyle(viewport);
    const gutters = [surfaceStyle.paddingLeft, surfaceStyle.paddingRight,
      viewportStyle.paddingLeft, viewportStyle.paddingRight]
      .reduce((sum, value) => sum + (parseFloat(value) || 0), 0);
    const available = workspace.clientWidth
      - (viewport.getBoundingClientRect().left - workspace.getBoundingClientRect().left);
    const percentage = surface.classList.contains('seamless') ? 100 : Math.max(25, Math.min(100,
      Math.floor((available - 18) / (page.offsetWidth + gutters) * 100)));
    if (available <= 0 || Number(bridge.value) === percentage) return;
    bridge.value = String(percentage);
    bridge.dispatchEvent(new target.Event('input', { bubbles: true }));
  };
  const schedule = () => {
    if (enabled && !frame) frame = target.requestAnimationFrame(fit);
  };
  const resize = target.ResizeObserver ? new target.ResizeObserver(schedule) : null;
  // The File tab and editor mode switches replace the editor DOM.
  const mutation = target.MutationObserver ? new target.MutationObserver(records => {
    if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node =>
      node.nodeType === 1 && (node.matches?.('.editor-surface, .document-workspace, .infinite-pm-page, .file-sidebar')
        || node.querySelector?.('.editor-surface, .infinite-pm-page'))))) schedule();
  }) : null;
  mutation?.observe(target.document.documentElement, { childList: true, subtree: true });
  const toggle = event => {
    enabled = Boolean(event.detail);
    if (enabled) {
      // Reapply even when the last fitted value matches: manual zoom may have
      // changed the current percentage since fitting was disabled.
      const bridge = target.document.querySelector('.zoom-fit-bridge');
      if (bridge) bridge.value = '';
      schedule();
    }
  };
  target.addEventListener('infinite-editor-fit-width', toggle);
  target.addEventListener('resize', schedule);
  schedule();
  return () => {
    target.cancelAnimationFrame(frame);
    resize?.disconnect();
    mutation?.disconnect();
    target.removeEventListener('infinite-editor-fit-width', toggle);
    target.removeEventListener('resize', schedule);
  };
}
