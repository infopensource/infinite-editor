// Set transfer data synchronously: desktop IPC cannot set it after dragstart returns.
window.__infinitePackageExplorerAbort?.abort();
const controller = new AbortController();
window.__infinitePackageExplorerAbort = controller;
const options = { capture: true, signal: controller.signal };
document.addEventListener('dragstart', event => {
  const row = event.target.closest?.('[data-workspace-path]');
  if (!row || !event.dataTransfer) return;
  event.dataTransfer.effectAllowed = 'copy';
  event.dataTransfer.setData('application/x-infinite-workspace-file', row.dataset.workspacePath);
}, options);
const targetFor = event => event.target.closest?.('[data-package-folder]') ?? event.target.closest?.('#package-browser');
document.addEventListener('dragover', event => {
  const target = targetFor(event);
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  document.querySelectorAll('.package-drop-target').forEach(node => node.classList.remove('package-drop-target'));
  target.classList.add('package-drop-target');
}, options);
for (const type of ['dragleave', 'dragend', 'drop']) {
  document.addEventListener(type, () => {
    document.querySelectorAll('.package-drop-target').forEach(node => node.classList.remove('package-drop-target'));
  }, options);
}
const sendFiles = async (files, prefix, revision) => {
  try {
    let total = 0;
    const data = [];
    for (const file of files) {
      total += file.size;
      if (file.size > 128 * 1024 * 1024 || total > 512 * 1024 * 1024) throw new Error('添加的文件大小超过文档包限制');
      const bytes = new Uint8Array(await file.arrayBuffer());
      const chunks = [];
      for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
      data.push({ name: file.name, content: btoa(chunks.join('')) });
    }
    dioxus.send({ prefix, revision, files: data });
  } catch (error) { dioxus.send({ prefix, revision, error: error.message }); }
};
document.addEventListener('drop', event => {
  const target = targetFor(event);
  const browser = document.getElementById('package-browser');
  const transfer = event.dataTransfer;
  if (!target || !browser || !transfer) return;
  if (browser.dataset.busy === 'true') { event.preventDefault(); event.stopImmediatePropagation(); return; }
  const prefix = target.dataset.packageFolder ?? '';
  const revision = Number(browser.dataset.revision);
  const path = transfer.getData('application/x-infinite-workspace-file');
  const uris = transfer.getData('text/uri-list') || transfer.getData('text/plain');
  const urls = uris?.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  const localUris = urls?.length && urls.every(value => value.startsWith('file:'));
  // Leave native hover paths to Dioxus when the webview supplies no DOM payload.
  if (!path && !localUris && !transfer.files.length) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (path) dioxus.send({ prefix, revision, paths: [path] });
  else if (localUris) dioxus.send({ prefix, revision, uris });
  else void sendFiles(Array.from(transfer.files), prefix, revision);
}, options);
document.addEventListener('change', event => {
  if (event.target.id !== 'package-add-files') return;
  const browser = document.getElementById('package-browser');
  void sendFiles(Array.from(event.target.files), browser.dataset.selectedFolder ?? '', Number(browser.dataset.revision));
  event.target.value = '';
}, options);
await new Promise(() => {});
