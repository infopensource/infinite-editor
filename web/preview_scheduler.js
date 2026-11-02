export async function renderScheduledPreview(api, config) {
  const scheduler = api.getScheduler();
  let scope;
  try {
    scope = await scheduler.waitForView('preview', 'source', config.documentRevision, config.editRevision);
  } catch (error) {
    return error.name === 'AbortError' ? { ok: true, stale: true } : { ok: false, error: error.message };
  }
  const task = scope.schedule('preview', async job => {
    api.syncPreview(config.hostId, config.previewId);
    await new Promise((resolve, reject) => {
      const events = ['infinite-math-renderer-ready', 'infinite-document-renderer-ready'];
      const cleanup = () => {
        clearTimeout(timeout);
        for (const event of events) window.removeEventListener(event, ready);
        job.signal.removeEventListener('abort', abort);
      };
      const abort = () => { cleanup(); reject(new DOMException('Preview superseded', 'AbortError')); };
      const ready = () => {
        if (window.InfiniteMathRenderer && window.InfiniteDocumentRenderer?.updatePreview) { cleanup(); resolve(); }
      };
      const timeout = setTimeout(() => { cleanup(); reject(new Error('预览脚本在 5 秒内未就绪')); }, 5000);
      job.cleanup(cleanup);
      for (const event of events) window.addEventListener(event, ready);
      job.signal.addEventListener('abort', abort, { once: true });
      ready();
    });
    if (!job.current()) throw new DOMException('Preview superseded', 'AbortError');
    const root = document.getElementById(config.rootId);
    const staging = document.getElementById(config.stagingId);
    if (!root || !staging || !scope.host.isConnected) throw new Error('找不到 Markdown 预览节点');
    const result = window.InfiniteDocumentRenderer.updatePreview(root, staging.innerHTML, config.resources, job.stamp);
    if (result?.ok && !result.stale) root.closest('.markdown-preview-pane')?.classList.add('preview-ready');
    api.syncPreview(config.hostId, config.previewId);
    return result;
  }, { frame: true, edit: true });
  const result = await task.promise;
  return result.status === 'completed' ? result.value : result.status === 'cancelled'
    ? { ok: true, stale: true } : { ok: false, error: result.value?.message ?? '预览失败' };
}
