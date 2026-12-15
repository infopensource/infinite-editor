// Front matter wrappers are attribute-free, apart from optional abstract titles.
const opening = /^(?:<authors>|<author>|<abstract(?:[ \t]+title[ \t]*=[ \t]*(?:"([^"\r\n\0]*)"|'([^'\r\n\0]*)')[ \t]*)?>)/u;
const closing = { abstract: "</abstract>", author: "</author>", authors: "</authors>" };
const entities = { amp: '&', quot: '"', apos: "'", '#39': "'", lt: '<', gt: '>' };

export function paperBlockOpening(tag, title) {
  if (tag === "author" || tag === "authors") return "<" + tag + ">";
  if (!title) return '<abstract>';
  const escaped = title.replace(/[&"<>]/gu, character => ({
    '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;',
  })[character]);
  return `<abstract title="${escaped}">`;
}

export function parsePaperBlock(source) {
  const raw = source.trim();
  const opener = opening.exec(raw);
  if (!opener) return null;
  const tag = opener[0].startsWith("<author") ? opener[0].slice(1, -1) : "abstract";
  const close = closing[tag];
  if (!raw.endsWith(close) || opener[0].length > raw.length - close.length) return null;
  const inner = raw.slice(opener[0].length, -close.length);
  if (inner.includes(close)) return null;
  for (const match of inner.matchAll(/<(?:abstract|author)/gu)) {
    if (opening.test(inner.slice(match.index))) return null;
  }
  const title = (opener[1] ?? opener[2] ?? '')
    .replace(/&(amp|quot|apos|#39|lt|gt);/gu, (_, entity) => entities[entity]).trim() || null;
  return {
    tag,
    title,
    body: inner.trim(),
    bodyOffset: source.length - source.trimStart().length + opener[0].length + inner.length - inner.trimStart().length,
  };
}

export function coalescePaperBlocks(root, source) {
  if (!source.includes("<abstract") && !source.includes("<author")) return root;
  const lastClose = {
    abstract: source.lastIndexOf(closing.abstract),
    author: source.lastIndexOf(closing.author),
    authors: source.lastIndexOf(closing.authors),
  };
  const children = [];
  for (let index = 0; index < root.children.length; index++) {
    const node = root.children[index];
    const start = node.position?.start.offset;
    const opener = ['html', 'paragraph'].includes(node.type)
      && (source.startsWith('<abstract', start) || source.startsWith('<author', start))
      ? opening.exec(source.slice(start)) : null;
    if (!opener) { children.push(node); continue; }
    const tag = opener[0].startsWith("<author") ? opener[0].slice(1, -1) : "abstract";
    const bodyStart = start + opener[0].length;
    if (bodyStart > lastClose[tag]) { children.push(node); continue; }
    const close = source.indexOf(closing[tag], bodyStart) + closing[tag].length;
    let last = index;
    while (last < root.children.length && root.children[last].position.end.offset < close) last++;
    const final = root.children[last];
    const raw = final && source.slice(start, final.position.end.offset);
    if (!final || !parsePaperBlock(raw)) { children.push(node); continue; }
    children.push({ type: 'html', value: raw, position: { start: node.position.start, end: final.position.end } });
    index = last;
  }
  root.children = children;
  return root;
}
