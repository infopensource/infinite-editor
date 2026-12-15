import { authorsDOM, parseAuthors } from "./markdown/authors.js";
import { noteLabel } from "../notes.js";
import { Schema } from "prosemirror-model";
import { tablePageBreakAttribute } from "../table_layout.js";
import { bulletList, listItem, orderedList } from "prosemirror-schema-list";
import { normalizeFontFamily, normalizeFontSize } from "../font_format.js";
import { cellDOMAttrs, tableDOMAttrs, readDOMCell, readDOMTable, rowDOMAttrs, sizeMm, tableColumnStyles } from "./tables/format.js";

const alignmentAttrs = (node) => {
  const style = [];
  if (node.attrs.textAlign) style.push(`text-align:${node.attrs.textAlign};text-align-last:auto`);
  if (node.attrs.indent) style.push(`margin-inline-start:${node.attrs.indent * 2}em`);
  return {
    ...(style.length ? { style: style.join(";") } : {}),
    ...(node.attrs.indent ? { "data-indent": node.attrs.indent } : {}),
  };
};
const readIndent = (element) => Math.max(0, Number.parseInt(element.dataset.indent, 10) || 0);
const readAlignment = (element) => ["left", "center", "right", "justify"].includes(element.style.textAlign) ? element.style.textAlign : null;

const blockDom = (tag) => [tag, 0];

const baseSchema = new Schema({
  nodes: {
    doc: { content: "block+" },
    paragraph: {
      attrs: { textAlign: { default: null }, indent: { default: 0 } },
      content: "inline*",
      group: "block",
      parseDOM: [{ tag: "p", getAttrs: (element) => ({ textAlign: readAlignment(element), indent: readIndent(element) }) }],
      toDOM: (node) => ["p", alignmentAttrs(node), 0],
    },
    authors: {
      group: "block",
      atom: true,
      attrs: { data: {} },
      parseDOM: [{
        tag: "section[data-paper-authors][data-author-body]",
        getAttrs: element => {
          const data = parseAuthors(element.dataset.authorBody);
          return data ? { data } : false;
        },
      }],
      toDOM: node => authorsDOM(node.attrs.data),
      leafText: node => node.attrs.data.people.map(person => person.name).join(", "),
    },
    author: {
      group: "block",
      content: "block+",
      defining: true,
      isolating: true,
      parseDOM: [{ tag: "section[data-paper-author]" }],
      toDOM: () => ["section", { class: "paper-author", "data-paper-author": "true" }, 0],
    },
    abstract: {
      attrs: { title: { default: null } },
      group: "block",
      content: "block+",
      defining: true,
      isolating: true,
      parseDOM: [{
        tag: "section[data-paper-abstract]",
        getAttrs: element => ({
          title: element.dataset.abstractTitle?.replace(/[\r\n\0]/gu, " ").trim() || null,
        }),
        contentElement: element => element.querySelector(":scope > .paper-abstract-body") ?? element,
      }],
      toDOM: node => ["section", {
        class: "paper-abstract",
        "data-paper-abstract": "true",
        "data-abstract-title": node.attrs.title,
      }, ["div", { class: "paper-abstract-body" }, 0]],
    },
    blockquote: {
      content: "block+",
      group: "block",
      defining: true,
      parseDOM: [{ tag: "blockquote" }],
      toDOM: () => blockDom("blockquote"),
    },
    heading: {
      attrs: { level: { default: 1 }, textAlign: { default: null }, indent: { default: 0 } },
      content: "inline*",
      group: "block",
      defining: true,
      parseDOM: Array.from({ length: 6 }, (_, index) => ({
        tag: `h${index + 1}`,
        getAttrs: (element) => ({ level: index + 1, textAlign: readAlignment(element), indent: readIndent(element) }),
      })),
      toDOM: (node) => [`h${node.attrs.level}`, alignmentAttrs(node), 0],
    },
    code_block: {
      attrs: { params: { default: "" } },
      content: "text*",
      marks: "",
      group: "block",
      code: true,
      defining: true,
      parseDOM: [{ tag: "pre", preserveWhitespace: "full", getAttrs: element => ({ params: element.dataset.codeInfo || "" }) }],
      toDOM: node => ["pre", node.attrs.params ? { "data-code-info": node.attrs.params } : {}, ["code", 0]],
    },
    horizontal_rule: {
      group: "block",
      atom: true,
      parseDOM: [{ tag: "hr" }],
      toDOM: () => ["hr"],
    },
    hard_break: {
      inline: true,
      group: "inline",
      selectable: false,
      parseDOM: [{ tag: "br" }],
      toDOM: () => ["br"],
    },
    image: {
      inline: true,
      group: "inline",
      draggable: true,
      atom: true,
      attrs: {
        src: {},
        alt: { default: null },
        title: { default: null },
      },
      parseDOM: [{
        tag: "img[src]",
        getAttrs: (element) => ({
          src: element.getAttribute("src"),
          alt: element.getAttribute("alt"),
          title: element.getAttribute("title"),
        }),
      }],
      toDOM: (node) => ["img", node.attrs],
    },
    math_inline: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { value: {} },
      parseDOM: [{
        tag: "span[data-math-inline]",
        getAttrs: (element) => ({ value: element.dataset.mathSource ?? "" }),
      }],
      toDOM: (node) => [
        "span",
        { "data-math-inline": "true", "data-math-source": node.attrs.value },
        `$${node.attrs.value}$`,
      ],
    },
    math_block: {
      group: "block",
      atom: true,
      attrs: { value: {}, meta: { default: null } },
      parseDOM: [{
        tag: "div[data-math-block]",
        getAttrs: (element) => ({
          value: element.dataset.mathSource ?? "",
          meta: element.dataset.mathMeta ?? null,
        }),
      }],
      toDOM: (node) => [
        "div",
        { "data-math-block": "true", "data-math-source": node.attrs.value, ...(node.attrs.meta ? { "data-math-meta": node.attrs.meta } : {}) },
        `$$\n${node.attrs.value}\n$$`,
      ],
    },
    page_break: {
      group: "block",
      atom: true,
      attrs: { source: { default: "<!-- infinite-editor:page-break -->" } },
      parseDOM: [{ tag: "div[data-page-break]" }],
      toDOM: () => ["div", { "data-page-break": "true" }, "Page break"],
    },
    link_definition: {
      group: "block",
      atom: true,
      selectable: false,
      attrs: {
        identifier: {},
        href: {},
        title: { default: null },
        source: { default: "" },
      },
      parseDOM: [{
        tag: "div[data-link-definition]",
        getAttrs: (element) => ({
          identifier: element.dataset.definitionIdentifier ?? "",
          href: element.dataset.definitionHref ?? "",
          title: element.dataset.definitionTitle ?? null,
          source: element.textContent ?? "",
        }),
      }],
      toDOM: (node) => [
        "div",
        {
          "data-link-definition": "true",
          "data-definition-identifier": node.attrs.identifier,
          "data-definition-href": node.attrs.href,
          ...(node.attrs.title ? { "data-definition-title": node.attrs.title } : {}),
          hidden: "hidden",
          "aria-hidden": "true",
        },
        node.attrs.source,
      ],
    },
    footnote_definition: {
      group: "block",
      content: "block+",
      defining: true,
      attrs: { identifier: {} },
      parseDOM: [{
        tag: "section[data-footnote-definition]",
        getAttrs: (element) => ({ identifier: element.dataset.footnoteDefinition }),
        contentElement: "[data-footnote-content]",
      }],
      toDOM: (node) => [
        "section",
        { "data-footnote-definition": node.attrs.identifier, class: "footnote-definition" },
        ["span", { class: "footnote-label", contenteditable: "false" }, noteLabel(node.attrs.identifier)],
        ["div", { "data-footnote-content": "true", class: "footnote-content" }, 0],
      ],
    },
    footnote_reference: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { identifier: {} },
      parseDOM: [{
        tag: "sup[data-footnote-reference]",
        getAttrs: (element) => ({ identifier: element.dataset.footnoteReference }),
      }],
      toDOM: (node) => [
        "sup",
        { "data-footnote-reference": node.attrs.identifier, class: "footnote-reference" },
        noteLabel(node.attrs.identifier),
      ],
    },
    table: {
      group: "block",
      content: "table_row+",
      isolating: true,
      attrs: { align: { default: [] }, header: { default: true }, widths: { default: [] }, widthsMm: { default: [] }, borderWidthPt: { default: null }, borders: { default: 'all' }, banded: { default: false } },
      parseDOM: [{ tag: "table", getAttrs: readDOMTable }],
      toDOM: node => ["table", tableDOMAttrs(node), ["colgroup", ...tableColumnStyles(node).map(width => ["col", { style: `width:${width}` }])], ["tbody", 0]],
    },
    table_row: {
      content: "(table_header | table_cell)+",
      attrs: { pageBreakBefore: { default: false }, heightMm: { default: null } },
      parseDOM: [{ tag: "tr", getAttrs: element => ({
        pageBreakBefore: element.getAttribute(tablePageBreakAttribute) === "true",
        heightMm: element.style.height.endsWith("mm") ? sizeMm(parseFloat(element.style.height)) : null,
      }) }],
      toDOM: node => ["tr", rowDOMAttrs(node), 0],
    },
    table_header: {
      attrs: { align: { default: null }, rowspan: { default: 1 }, colspan: { default: 1 }, covered: { default: false }, fill: { default: null }, valign: { default: 'top' } },
      content: "block+",
      isolating: true,
      parseDOM: [{ tag: "th", getAttrs: readDOMCell }],
      toDOM: node => ["th", cellDOMAttrs(node), 0],
    },
    table_cell: {
      attrs: { align: { default: null }, rowspan: { default: 1 }, colspan: { default: 1 }, covered: { default: false }, fill: { default: null }, valign: { default: 'top' } },
      content: "block+",
      isolating: true,
      parseDOM: [{ tag: "td", getAttrs: readDOMCell }],
      toDOM: node => ["td", cellDOMAttrs(node), 0],
    },
    opaque_block: {
      group: "block",
      atom: true,
      code: true,
      attrs: { source: {}, kind: { default: "unknown" } },
      parseDOM: [{
        tag: "pre[data-opaque-source]",
        preserveWhitespace: "full",
        getAttrs: (element) => ({
          source: element.textContent ?? "",
          kind: element.dataset.opaqueKind ?? "unknown",
        }),
      }],
      toDOM: (node) => [
        "pre",
        { "data-opaque-source": "true", "data-opaque-kind": node.attrs.kind },
        node.attrs.source,
      ],
    },
    opaque_inline: {
      inline: true,
      group: "inline",
      atom: true,
      attrs: { source: {}, kind: { default: "unknown" } },
      parseDOM: [{
        tag: "code[data-opaque-inline]",
        getAttrs: (element) => ({
          source: element.textContent ?? "",
          kind: element.dataset.opaqueKind ?? "unknown",
        }),
      }],
      toDOM: (node) => [
        "code",
        { "data-opaque-inline": "true", "data-opaque-kind": node.attrs.kind },
        node.attrs.source,
      ],
    },
    ordered_list: { ...orderedList, content: "list_item+", group: "block" },
    bullet_list: { ...bulletList, content: "list_item+", group: "block" },
    list_item: {
      ...listItem,
      attrs: { checked: { default: null }, indent: { default: 0 }, continuation: { default: false } },
      content: "paragraph block*",
      parseDOM: [{ tag: "li", getAttrs: (element) => ({
        indent: readIndent(element),
        continuation: element.hasAttribute("data-list-continuation"),
        checked: element.hasAttribute("data-task-checked") ? element.dataset.taskChecked === "true" : null,
      }) }],
      toDOM: (node) => ["li", {
        ...alignmentAttrs(node),
        ...(node.attrs.continuation ? { "data-list-continuation": "true" } : {}),
        ...(node.attrs.checked === null ? {} : { "data-task-checked": String(node.attrs.checked) }),
      }, 0],
    },
    text: { group: "inline" },
  },
  marks: {
    font_family: {
      attrs: { value: {} },
      parseDOM: [{ style: "font-family", getAttrs: value => {
        const family = normalizeFontFamily(value.replace(/^["']|["']$/gu, ""));
        return family ? { value: family } : false;
      } }],
      toDOM: mark => ["span", { style: `font-family:${mark.attrs.value}` }, 0],
    },
    font_size: {
      attrs: { value: {} },
      parseDOM: [{ style: "font-size", getAttrs: value => {
        const match = /^([\d.]+)(pt|px)$/u.exec(value);
        const size = match && normalizeFontSize(String(Number(match[1]) * (match[2] === "px" ? 0.75 : 1)));
        return size ? { value: size } : false;
      } }],
      toDOM: mark => ["span", { style: `font-size:${mark.attrs.value}pt` }, 0],
    },
    link: {
      attrs: { href: {}, title: { default: null } },
      inclusive: false,
      parseDOM: [{
        tag: "a[href]",
        getAttrs: (element) => ({
          href: element.getAttribute("href"),
          title: element.getAttribute("title"),
        }),
      }],
      toDOM: (mark) => ["a", mark.attrs, 0],
    },
    em: {
      parseDOM: [{ tag: "em" }, { tag: "i" }, { style: "font-style=italic" }],
      toDOM: () => ["em", 0],
    },
    strong: {
      parseDOM: [
        { tag: "strong" },
        { tag: "b", getAttrs: (node) => node.style.fontWeight !== "normal" && null },
        { style: "font-weight=400", clearMark: (mark) => mark.type.name === "strong" },
        { style: "font-weight", getAttrs: (value) => /^(bold(er)?|[5-9]\d{2,})$/.test(value) && null },
      ],
      toDOM: () => ["strong", 0],
    },
    code: {
      code: true,
      excludes: "_",
      parseDOM: [{ tag: "code" }],
      toDOM: () => ["code", 0],
    },
    strike: {
      parseDOM: [{ tag: "s" }, { tag: "del" }, { tag: "strike" }],
      toDOM: () => ["s", 0],
    },
  },
});

export const wysiwygSchema = baseSchema;
