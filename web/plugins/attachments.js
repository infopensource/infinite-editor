import { fail } from './manifest.js';
const TEXT = /\.(?:txt|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|xml|html|css|js|mjs|cjs|ts|tsx|jsx|rs|py|go|c|h|cpp|hpp|java|sh|sql|log)$/i;
const IMAGE = /^image\/(?:png|jpeg|webp)$/;
const id = () => [...crypto.getRandomValues(new Uint8Array(16))].map(n => n.toString(16).padStart(2, '0')).join('');
const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
export const attachmentInfo = ({ id, name, kind }) => ({ id, name, kind });
// Only host UI can stage or capture context. A guest can read only tokens that
// were issued to this plugin by an explicit send; staging is never a grant.
export class AttachmentStore {
  constructor() { this.pending = []; this.turns = new Map(); }
  stage(value) {
    if (!value || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 200 || !['text', 'image'].includes(value.kind)) fail('附件格式无效');
    if (value.kind === 'text' && (typeof value.text !== 'string' || value.text.length > 24000)) fail('文本附件最多 24000 字符，请分段添加');
    if (value.kind === 'image' && (typeof value.url !== 'string' || !/^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(value.url) || value.url.length > 150000)) fail('图片附件格式无效或过大');
    if (this.pending.length >= 4 || bytes([...this.pending, value]) > 320000) fail('每条消息最多 4 个附件，请移除部分内容后重试');
    const record = { ...value, id: id() }; this.pending.push(record); return attachmentInfo(record);
  }
  remove(key) { this.pending = this.pending.filter(item => item.id !== key); }
  capture() {
    if (!this.pending.length) return null;
    // Never evict a queued/retry context silently. Start a new conversation
    // after the explicit per-session memory budget is reached.
    if (this.turns.size >= 24 || [...this.turns.values()].reduce((n, items) => n + bytes(items), 0) + bytes(this.pending) > 3_000_000) fail('本会话附件已达上限，请新建会话后继续');
    const token = id(), attachments = this.pending; this.turns.set(token, attachments); this.pending = [];
    return { token, attachments: attachments.map(attachmentInfo) };
  }
  read(token) { if (typeof token !== 'string' || !this.turns.has(token)) fail('附件上下文已失效或不属于此插件'); return structuredClone(this.turns.get(token)); }
  clear() { this.pending = []; this.turns.clear(); }
}
const readBuffer = file => file.arrayBuffer ? file.arrayBuffer() : new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.onerror = () => reject(new Error('附件读取失败')); reader.readAsArrayBuffer(file); });
export async function readAttachment(file, target = window) {
  if (!file || file.size > 8 * 1024 * 1024) fail('单个附件最多 8 MiB');
  const name = file.name?.slice(0, 200) || '附件';
  if (IMAGE.test(file.type)) {
    const url = target.URL.createObjectURL(file);
    try {
      const image = new target.Image(); image.src = url; await image.decode();
      if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 32_000_000) fail('图片尺寸过大');
      let scale = Math.min(1, 1280 / Math.max(image.naturalWidth, image.naturalHeight));
      for (let pass = 0; pass < 7; pass++) {
        const canvas = document.createElement('canvas'); canvas.width = Math.max(1, Math.round(image.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', .8);
        if (data.length <= 132000) return { kind: 'image', name, url: data }; scale *= .72;
      }
      fail('图片压缩后仍过大，请裁剪后重试');
    } finally { target.URL.revokeObjectURL(url); }
  }
  if (!(TEXT.test(name) || /^text\//.test(file.type) || file.type === 'application/json')) fail('支持文本、Markdown、代码、CSV 和 PNG/JPEG/WebP 图片；请先将此文件导出为文本');
  const data = await readBuffer(file); let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); } catch { fail('文本附件需要 UTF-8 编码'); }
  if (text.includes('\0')) fail('不能把二进制文件作为文本附件');
  if (!text.trim()) fail('附件内容为空');
  return { kind: 'text', name, text };
}
