import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
const parser = unified().use(remarkParse).use(remarkGfm);
// Render passive Markdown with DOM constructors. No HTML, images, URLs or
// attributes from model output become active page content.
export function renderMessageMarkdown(source) {
  const root = document.createElement('div'); root.className = 'plugin-markdown';
  let count = 0;
  const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const punctuation = /[\p{P}\p{S}]/u, word = /[\p{L}\p{N}]/u;
  let tree = parser.parse(source), sentinel = '';
  if (source.includes('**') && cjk.test(source)) {
    // Repair CJK punctuation flanking before parsing emphasis so adjacent
    // pairs cannot bind to one another. Protect code, HTML, URLs and escapes.
    const protectedRanges = [];
    const protect = item => {
      if (['code', 'inlineCode', 'html', 'image', 'imageReference', 'definition', 'link', 'linkReference'].includes(item.type)) { if (item.position) protectedRanges.push([item.position.start.offset, item.position.end.offset]); }
      else for (const child of item.children || []) protect(child);
    };
    protect(tree); protectedRanges.sort((a, b) => a[0] - b[0]);
    for (let code = 0xe000; code < 0xe100; code++) if (!source.includes(String.fromCharCode(code))) { sentinel = String.fromCharCode(code); break; }
    if (sentinel) {
      const escaped = offset => { let count = 0; while (offset > 0 && source[--offset] === '\\') count++; return count % 2 === 1; };
      let cursor = 0, range = 0, repaired = '';
      for (const match of source.matchAll(/\*\*([^*\n]+)\*\*/g)) {
        const start = match.index, end = start + match[0].length, inner = match[1], before = source[start - 1] || '', after = source[end] || '';
        while (protectedRanges[range]?.[1] <= start) range++;
        if (protectedRanges[range]?.[0] < end || before === '*' || after === '*' || escaped(start) || escaped(end - 2) || !cjk.test(inner) || !(punctuation.test(inner[0]) && word.test(before) || punctuation.test(inner.at(-1)) && word.test(after))) continue;
        repaired += source.slice(cursor, start) + '**' + sentinel + inner + sentinel + '**'; cursor = end;
      }
      if (cursor) tree = parser.parse(repaired + source.slice(cursor));
    }
  }
  // Inserted delimiter bridges never reach displayed/copied text. The chosen
  // character does not occur in the source, including code and escaped text.
  const clean = value => sentinel ? (value || '').split(sentinel).join('') : value || '';
  function render(item, depth = 0) {
    if (++count > 4000 || depth > 32) return document.createTextNode('');
    if (item.type === 'text') return document.createTextNode(clean(item.value));
    if (item.type === 'html') return document.createTextNode(item.value || '');
    if (item.type === 'image' || item.type === 'imageReference') return document.createTextNode(item.alt || '');
    if (item.type === 'definition') return document.createTextNode('');
    const tag = { paragraph: 'p', strong: 'strong', emphasis: 'em', delete: 's', inlineCode: 'code', code: 'pre', blockquote: 'blockquote', listItem: 'li', thematicBreak: 'hr', break: 'br', table: 'table', tableRow: 'tr', tableCell: 'td' }[item.type]
      || (item.type === 'heading' ? `h${Math.max(3, Math.min(6, (item.depth || 1) + 2))}` : item.type === 'list' ? item.ordered ? 'ol' : 'ul' : 'span');
    const el = document.createElement(tag);
    if (item.type === 'code' || item.type === 'inlineCode') el.textContent = clean(item.value);
    else for (const child of item.children || []) el.append(render(child, depth + 1));
    return el;
  }
  for (const item of tree.children) root.append(render(item));
  return root;
}
