import { zlibSync, unzlibSync } from "fflate";

// A Markdown link definition keeps the library portable and invisible in rendered output.
// Only explicit links owned by the citation tool are ever rewritten.
const libraryId = "infinite-references-v1";
const citePrefix = "#ie-cite-";
const bibPrefix = "#ie-bib-";
function encode(value) {
  // Stable key order makes a second refresh idempotent.
  let bytes = new TextEncoder().encode(JSON.stringify(value, (_, field) =>
    field && typeof field === "object" && !Array.isArray(field)
      ? Object.fromEntries(Object.keys(field).sort().map(key => [key, field[key]]))
      : field));
  let prefix = "";
  if (bytes.length > 1024) {
    if (bytes.length > 8_000_000) throw Error("文献数据超过 8 MB，请分批导入");
    prefix = "z" + bytes.length + ".";
    bytes = zlibSync(bytes);
  }
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return prefix + btoa(binary).replaceAll("/", "_").replaceAll("+", "-").replace(/=+$/, "");
}
function decode(value) {
  const compressed = /^z(\d{1,7})\./.exec(value);
  if (compressed) value = value.slice(compressed[0].length);
  const raw = atob(value.replaceAll("_", "/").replaceAll("-", "+"));
  let bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
  if (compressed) {
    const size = Number(compressed[1]);
    if (size > 8_000_000) throw Error("文献数据过大");
    bytes = unzlibSync(bytes, { out: new Uint8Array(size + 1) });
    if (bytes.length !== size) throw Error("压缩文献数据损坏");
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

function link(label, href) {
  const text = label.replace(/\s+/gu, " ").replace(/[\[\]]/gu, "\\$&");
  return "[" + text + "](" + href + ")";
}

function range(node) {
  return { from: node.position.start.offset, to: node.position.end.offset };
}

function inlineText(node) {
  return node.children ? node.children.map(inlineText).join("") : node.value || "";
}

export function readReferences(tree) {
  const citations = [], rows = [], notes = new Map();
  let library, definition;
  function visit(node, noteId) {
    if (node.type === "footnoteReference" && !notes.has(node.identifier)) {
      notes.set(node.identifier, { offset: range(node).from, index: notes.size + 1 });
    }
    if (node.type === "footnoteDefinition") noteId = node.identifier;
    if (node.type === "link" && node.url.startsWith(citePrefix)) {
      const [id, locator] = decode(node.url.slice(citePrefix.length));
      citations.push({ ...range(node), id, locator, noteId, href: node.url, text: inlineText(node) });
    }
    for (const child of node.children ?? []) visit(child, noteId);
  }
  for (const node of tree.children) {
    if (node.type === "definition" && node.identifier === libraryId) {
      if (definition || !node.url.startsWith("#")) throw Error("文献库定义重复或已损坏");
      definition = range(node);
      library = decode(node.url.slice(1));
      if (!Array.isArray(library?.items)) throw Error("文献库数据损坏");
    }
    const first = node.children?.[0];
    if (node.type === "paragraph" && node.children.length === 1 && first.type === "link"
      && /^#ie-bib-\d+$/.test(first.url)) rows.push(range(node));
    visit(node);
  }
  for (const c of citations) {
    const note = notes.get(c.noteId);
    c.note = note?.index;
    c.order = note?.offset ?? c.from;
  }
  citations.sort((a, b) => a.order - b.order || a.from - b.from);
  if (!definition) rows.length = 0; // A standalone fragment link is user content.
  return { library: library ?? { style: "gb", items: [] }, definition, citations, rows };
}

export function insertReference(markdown, offset, id, locator) {
  const marker = link("引文", citePrefix + encode([id, locator]));
  return markdown.slice(0, offset) + marker + markdown.slice(offset);
}

export function checkReferences({ library, citations }) {
  const issues = [], seen = new Set();
  const used = new Set(citations.map(c => c.id));
  for (const item of library.items) {
    const title = item.title || item.id;
    if (item.type === "article-journal" && !item["container-title"]) issues.push(title + " 未填写期刊名称");
    if (item.type === "book" && !item.publisher) issues.push(title + " 未填写出版社");
    if (item.type === "webpage" && !item.URL) issues.push(title + " 未填写网址");
    if (!item.title) issues.push(title + " 缺少标题");
    if (!item.author?.length && !item.editor?.length) issues.push(title + " 未填写作者或编者");
    if (!item.issued?.["date-parts"]?.[0]?.[0] && !item.issued?.literal) issues.push(title + " 未填写年份");
    const key = (item.DOI || item.title || "").trim().toLowerCase();
    if (key && seen.has(key)) issues.push(title + " 可能重复");
    seen.add(key);
    if (!used.delete(item.id)) issues.push(title + " 尚未引用");
  }
  return { issues, missing: [...used] };
}

export function renderReferences(markdown, doc, { labels, entries }) {
  const edits = doc.citations.map((c, i) => ({ ...c, value: link(labels[i], c.href) }));
  const blocks = entries.length ? ["参考文献", ...entries].map((row, i) => link(row, bibPrefix + i)) : [];
  blocks.push("[" + libraryId + "]: #" + encode(doc.library));
  // Remove individual generated paragraphs, never a range spanning user prose.
  for (const row of [...doc.rows, ...(doc.definition ? [doc.definition] : [])]) {
    const to = markdown.startsWith("\n\n", row.to) ? row.to + 2 : row.to;
    edits.push({ from: row.from, to, value: "" });
  }
  let output = "", cursor = 0;
  for (const edit of edits.sort((a, b) => a.from - b.from)) {
    if (edit.from < cursor) throw Error("文献标记重叠，请检查 Markdown 源码");
    output += markdown.slice(cursor, edit.from) + edit.value;
    cursor = edit.to;
  }
  output += markdown.slice(cursor);
  return output + (!output || output.endsWith("\n\n") ? "" : output.endsWith("\n") ? "\n" : "\n\n") + blocks.join("\n\n");
}
