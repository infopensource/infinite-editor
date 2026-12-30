import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import gb from "../csl/china-national-standard-gb-t-7714-2015-numeric.csl";
import authorDate from "../csl/china-national-standard-gb-t-7714-2015-author-date.csl";
import apa from "../csl/apa.csl";
import ieee from "../csl/ieee.csl";
import mla from "../csl/modern-language-association.csl";
import chicago from "../csl/chicago-author-date.csl";
import notes from "../csl/chicago-notes-bibliography.csl";
import vancouver from "../csl/elsevier-vancouver.csl";
import en from "../csl/en-US.xml";
import zh from "../csl/zh-CN.xml";
import { formatReferences } from "./engine.js";
import { checkReferences, insertReference, readReferences, renderReferences } from "./document.js";

export const styles = new Map([
  ["gb", ["GB/T 7714—2015 顺序编码制", gb]],
  ["authorDate", ["GB/T 7714—2015 著者年份制", authorDate]],
  ["apa", ["APA 7", apa]], ["ieee", ["IEEE", ieee]], ["mla", ["MLA 9", mla]],
  ["chicago", ["Chicago 18 著者年份", chicago]], ["notes", ["Chicago 18 注释与书目", notes]],
  ["vancouver", ["Elsevier Vancouver", vancouver]],
]);

export function customTitle(xml) {
  if (typeof xml !== "string" || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error("无效的 CSL 文件");
  const root = new DOMParser().parseFromString(xml, "application/xml").documentElement;
  const title = root.querySelector("info > title")?.textContent;
  if (root.localName !== "style" || !title || !root.querySelector("citation > layout")) {
    throw Error("请导入独立的 CSL 样式，依赖样式需要其父样式。");
  }
  return title;
}

const parser = unified().use(remarkParse).use(remarkGfm).use(remarkMath);
// Render only inline typography. Imported metadata must never become live HTML.
export function previewText(box, markdown) {
  const doc = box.ownerDocument;
  const tags = { emphasis: "em", strong: "strong", delete: "del", inlineCode: "code" };
  function append(parent, node) {
    const tag = tags[node.type];
    const target = tag ? doc.createElement(tag) : parent;
    if (node.children) node.children.forEach(child => append(target, child));
    else target.append(node.value ?? node.alt ?? "");
    if (tag) parent.append(target);
  }
  box.replaceChildren();
  markdown.split("\n").forEach((line, index) => {
    if (index) box.append("\n");
    const paragraph = parser.parse("x " + line).children[0];
    paragraph.children[0].value = paragraph.children[0].value.slice(2);
    append(box, paragraph);
  });
}

export function read(markdown) { return readReferences(parser.parse(markdown)); }

function note(markdown, offset, kind, body) {
  const used = new Set(Array.from(markdown.matchAll(/\[\^(?:\\?f|e)?(\d+)\]/giu), match => Number(match[1])));
  let next = 1;
  while (used.has(next)) next++;
  const marker = "[^" + kind + next + "]";
  const result = markdown.slice(0, offset) + marker + markdown.slice(offset) + "\n\n" + marker + ": " + body.replace(/\n/g, "\n    ");
  const matches = node => (node.type === "footnoteReference" && node.position.start.offset === offset)
    || node.children?.some(matches);
  if (!matches(parser.parse(result))) throw Error("请在正文的普通文字中插入脚注");
  return result;
}

export function manual(markdown, offset, kind, body) {
  if (!body.trim()) throw Error("请填写说明文字");
  return note(markdown, offset, kind, body.trim());
}

export function plan(source, library, insertion) {
  const xml = library.style === "custom" ? library.custom : styles.get(library.style)?.[1];
  if (!xml) throw Error("请先选择引用格式");
  if (library.style === "custom") customTitle(xml);
  let markdown = source;
  let doc = read(source), index = -1;
  if (insertion) {
    const { item, locator, offset, placement, before, after } = insertion;
    const count = doc.citations.length;
    if (placement) {
      const marker = insertReference("", 0, item.id, locator);
      markdown = note(source, offset, placement, before + marker + after);
    } else {
      markdown = insertReference(source, offset, item.id, locator);
    }
    doc = read(markdown);
    index = doc.citations.findIndex(c => (placement ? c.from >= source.length : c.from === offset) && c.id === item.id);
    if (index < 0 || doc.citations.length !== count + 1) throw Error("请在正文或脚注的普通文字中插入，避开代码和链接");
  }
  doc.library = library;
  const { issues, missing } = checkReferences(doc);
  if (missing.length) throw Error("找不到文献记录：" + missing.join("、"));
  if (!library.items.length && !doc.definition) return { markdown: source, issues, count: 0, entries: [] };
  const output = formatReferences(xml, { en, zh }, library.items, doc.citations);
  const result = renderReferences(markdown, doc, output);
  const verified = read(result);
  if (!verified.definition || verified.citations.length !== doc.citations.length ||
      verified.rows.length !== (output.entries.length ? output.entries.length + 1 : 0)) {
    throw Error("无法安全保存引文，请检查链接、代码块或文末格式");
  }
  if (!insertion && doc.citations.some((c, i) => c.text !== verified.citations[i].text)) issues.push("引文格式或编号有变化，请刷新全文");
  if (!insertion && result !== source) issues.push("文献库或参考文献需要刷新");
  return { markdown: result, count: doc.citations.length, issues, label: output.labels[index],
    entries: output.entries, entry: output.entries[output.ids.indexOf(insertion?.item.id)] };
}

export async function commit(editor, next) {
  const doc = editor.document, old = doc.getText();
  if (next === old) return;
  let from = 0, suffix = 0;
  while (from < old.length && old[from] === next[from]) from++;
  while (suffix < Math.min(old.length, next.length) - from &&
    old[old.length - suffix - 1] === next[next.length - suffix - 1]) suffix++;
  if (/[\uDC00-\uDFFF]/.test(old[from])) from--;
  if (suffix && /[\uDC00-\uDFFF]/.test(old[old.length - suffix])) suffix--;
  const range = { start: doc.positionAt(from), end: doc.positionAt(old.length - suffix) };
  const replacement = next.slice(from, next.length - suffix);
  if (replacement.length > 100000) throw Error("本次修改超过插件单次 10 万字符限制，请缩小导入范围或使用较小的样式文件");
  if (!await editor.edit(builder => builder.replace(range, replacement))) throw Error("文档已变化或编辑器尚未就绪，请重新打开引注");
}
