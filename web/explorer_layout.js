(() => {
  window.__infiniteExplorerLayoutAbort?.abort();
  const controller = new AbortController();
  window.__infiniteExplorerLayoutAbort = controller;
  const options = { signal: controller.signal };
  let dragging = null;
  const enabled = pane => pane.dataset.folderOpen === 'true' && pane.querySelector('#package-browser')?.dataset.expanded === 'true';
  const setHeight = (pane, value) => {
    const height = pane.getBoundingClientRect().height;
    if (!height) return;
    const minimum = Math.min(50, 28 / height * 100);
    const maximum = Math.max(minimum, (height - 33) / height * 100);
    const percentage = Math.max(minimum, Math.min(value, maximum));
    pane.closest('.file-sidebar').style.setProperty('--ie-package-height', `${percentage}%`);
    pane.querySelector('#explorer-pane-resize').setAttribute('aria-valuenow', String(Math.round(percentage)));
  };
  const stop = () => {
    if (dragging?.handle.hasPointerCapture(dragging.pointerId)) dragging.handle.releasePointerCapture(dragging.pointerId);
    dragging = null;
    document.body.classList.remove('explorer-split-resizing');
  };
  document.addEventListener('pointerdown', event => {
    const handle = event.target.closest?.('#explorer-pane-resize');
    if (!handle || event.button !== 0) return;
    const pane = handle.closest('.explorer-files');
    if (!enabled(pane)) return;
    event.preventDefault();
    dragging = { handle, pane, pointerId: event.pointerId };
    handle.setPointerCapture(event.pointerId);
    document.body.classList.add('explorer-split-resizing');
  }, options);
  document.addEventListener('pointermove', event => {
    if (!dragging || event.pointerId !== dragging.pointerId) return;
    if (!dragging.handle.isConnected || !enabled(dragging.pane)) { stop(); return; }
    const rect = dragging.pane.getBoundingClientRect();
    setHeight(dragging.pane, (event.clientY - rect.top) / rect.height * 100);
  }, options);
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) document.addEventListener(name, stop, options);
  window.addEventListener('blur', stop, options);
  controller.signal.addEventListener('abort', stop, { once: true });
  document.addEventListener('keydown', event => {
    const handle = event.target.closest?.('#explorer-pane-resize');
    if (!handle || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const pane = handle.closest('.explorer-files');
    if (!enabled(pane)) return;
    event.preventDefault();
    const rect = pane.getBoundingClientRect();
    const current = (handle.getBoundingClientRect().top - rect.top) / rect.height * 100;
    setHeight(pane, event.key === 'Home' ? 0 : event.key === 'End' ? 100 : current + (event.key === 'ArrowDown' ? 5 : -5));
  }, options);
  document.addEventListener('dblclick', event => {
    const handle = event.target.closest?.('#explorer-pane-resize');
    if (handle && enabled(handle.closest('.explorer-files'))) setHeight(handle.closest('.explorer-files'), 60);
  }, options);
})();
