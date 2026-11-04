import { icon } from './icons.js';
const node = (tag, text, attrs = {}) => { const el = document.createElement(tag); if (text != null) el.textContent = text; for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value); return el; };
// Source objects come from the host's sent-context store. The guest supplies
// only an opaque token, never an image URL or HTML to render.
export function renderAttachmentGallery(items, open) {
  const gallery = node('div', null, { class: 'plugin-message-attachments', 'aria-label': '消息附件' });
  for (const item of items.slice(0, 4)) {
    const isImage = item.kind === 'image' && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(item.url || '');
    const button = node('button', null, { type: 'button', class: `plugin-message-attachment${isImage ? ' plugin-message-image' : ''}`, 'aria-label': `${isImage ? '查看图片' : '查看附件'} ${item.name}` });
    if (isImage) button.append(node('img', null, { src: item.url, alt: item.name, loading: 'lazy' })); else button.append(icon('file', 18));
    button.append(node('span', item.name)); button.addEventListener('click', () => open?.(item)); gallery.append(button);
  }
  return gallery;
}
export function createAttachmentViewer(doc = document) {
  let dialog, lastFocus;
  const close = () => { if (!dialog) return; if (dialog.open && dialog.close) dialog.close(); dialog.remove(); dialog = null; lastFocus?.isConnected && lastFocus.focus({ preventScroll: true }); };
  return { close, dispose: close, open(item) {
    close(); lastFocus = doc.activeElement;
    dialog = node('dialog', null, { class: 'plugin-attachment-viewer', 'aria-label': item.name });
    const header = node('header'), title = node('strong', item.name), button = node('button', '×', { type: 'button', 'aria-label': '关闭附件预览' }); button.addEventListener('click', close); header.append(title, button); dialog.append(header);
    if (item.kind === 'image' && /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(item.url || '')) dialog.append(node('img', null, { src: item.url, alt: item.name }));
    else dialog.append(node('pre', item.text || ''));
    dialog.addEventListener('click', event => { if (event.target === dialog) close(); });
    dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
    (doc.querySelector('.word-shell') || doc.body).append(dialog); if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', ''); button.focus();
  } };
}
