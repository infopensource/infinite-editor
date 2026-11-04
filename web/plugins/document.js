import { fail, fields } from './manifest.js';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

const markdownParser = unified().use(remarkParse).use(remarkGfm);

export function scopedDocument(snapshot, scope) {
  const { anchor, head } = snapshot.selection;
  const from = scope === 'selection' ? Math.min(anchor, head) : 0;
  const to = scope === 'selection' ? Math.max(anchor, head) : snapshot.markdown.length;
  if (scope === 'selection' && from === to) fail('请先在编辑器中选择文本，或切换为当前文档');
  return { from, to, text: snapshot.markdown.slice(from, to) };
}
export function planEdits(snapshot, scope, patches, { reviewResources = false } = {}) {
  const allowed = scopedDocument(snapshot, scope);
  if (!Array.isArray(patches) || !patches.length || patches.length > 32) fail('每次只能提出 1–32 处修改');
  let total = 0;
  const edits = patches.map(patch => {
    fields(patch, ['before', 'after', 'at']);
    if (patch.at != null && (!Number.isInteger(patch.at) || patch.at < 0 || patch.at > allowed.text.length || patch.before !== '')) fail('插入位置无效；at 只用于空 before，且必须位于授权范围内');
    if (typeof patch.before !== 'string' || typeof patch.after !== 'string'
      || patch.before === patch.after || (total += patch.before.length + patch.after.length) > 100000) fail('修改内容无效或过大');
    const index = patch.before ? allowed.text.indexOf(patch.before) : (patch.at ?? allowed.text.length);
    if (index < 0 || (patch.before && allowed.text.indexOf(patch.before, index + 1) !== -1)) fail('原文不存在或不唯一，请提供更完整的上下文');
    const from = allowed.from + index, to = from + patch.before.length;
    const splitSurrogate = pos => pos > 0 && /[\uD800-\uDBFF]/.test(snapshot.markdown[pos - 1]) && /[\uDC00-\uDFFF]/.test(snapshot.markdown[pos] ?? '');
    if (splitSurrogate(from) || splitSurrogate(to)) fail('修改不能拆分 Unicode 字符');
    return { from, to, insert: patch.after, before: patch.before };
  }).sort((a, b) => a.from - b.from);
  for (let i = 1; i < edits.length; i++) if (edits[i].from <= edits[i - 1].to) fail('修改范围重叠或相邻，请合并后重试');
  let next = snapshot.markdown;
  for (const edit of [...edits].reverse()) next = next.slice(0, edit.from) + edit.insert + next.slice(edit.to);
  const risks = reviewRisks(snapshot.markdown, next);
  if (risks.length && !reviewResources) fail('新增资源需要用户在审阅中单独允许');
  return edits;
}

// Compare parsed final documents so reference definitions and small patches
// cannot bypass resource review. Previewing these effects never fetches them.
function contentEffects(markdown) {
  const ast = markdownParser.parse(markdown), definitions = new Map(), effects = new Map();
  const visit = (node, fn) => { fn(node); for (const child of node.children ?? []) visit(child, fn); };
  visit(ast, node => { if (node.type === 'definition') definitions.set(node.identifier.toLowerCase(), node.url); });
  const add = (kind, value) => { const key = `${kind}:${value}`; const item = effects.get(key); effects.set(key, { kind, value, count: (item?.count || 0) + 1 }); };
  visit(ast, node => {
    if (node.type === 'html') add('html', node.value);
    if (node.type === 'image') add('image', node.url);
    if (node.type === 'imageReference') add('image', definitions.get(node.identifier.toLowerCase()) ?? '');
    const href = node.type === 'link' ? node.url : node.type === 'linkReference' ? definitions.get(node.identifier.toLowerCase()) : null;
    if (href) add('link', href);
  });
  return effects;
}
export function reviewRisks(before, after) {
  if (before.length + after.length > 4_000_000) fail('文档过大，暂不支持插件修改');
  const previous = contentEffects(before), next = contentEffects(after), risks = [];
  for (const [key, effect] of next) {
    if (effect.count <= (previous.get(key)?.count || 0)) continue;
    const { kind, value } = effect, url = value.replace(/[\u0000-\u0020]/g, '');
    if (kind === 'image' || kind === 'link') {
      if (/^(?:javascript|vbscript|file|blob):/i.test(url) || /^data:/i.test(url) && !(kind === 'image' && /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=]+$/i.test(url))) fail('不能执行脚本或读取本地文件；请使用普通链接或图片地址');
      if (/^[a-z][a-z0-9+.-]*:/i.test(url) && !/^(?:https?:|data:image\/|inf-resource:)/i.test(url)) fail('资源地址协议不受支持');
    }
    if (kind === 'html') {
      // Raw HTML remains escaped in the editor. Never offer an approval that
      // would execute code, even in a future renderer that supports more HTML.
      if (/<\s*(?:script|iframe|object|embed|style|link|meta|base|svg|math)\b|\bon[a-z]+\s*=|(?:javascript|vbscript|file|data)\s*:/i.test(value)) fail('HTML 含可执行内容；请改用 Markdown 排版');
      risks.push({ kind, value: value.slice(0, 500), label: 'HTML 将作为源码保留，不执行脚本' });
    } else if (kind === 'image') risks.push({ kind, value, label: '插入图片；应用后可能加载此资源' });
  }
  return risks;
}
export function editedMarkdown(markdown, edits) {
  for (const edit of [...edits].reverse()) markdown = markdown.slice(0, edit.from) + edit.insert + markdown.slice(edit.to);
  return markdown;
}
export function sameSnapshot(a, b) {
  return !!a && !!b && a.documentRevision === b.documentRevision && a.editRevision === b.editRevision && a.markdown === b.markdown;
}
