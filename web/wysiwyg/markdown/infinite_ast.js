import { parsePaperBlock } from "./paper_block.js";

export const INFINITE_AST_VERSION = 1;

function rawSource(node, source) {
  const from = node?.position?.start?.offset;
  const to = node?.position?.end?.offset;
  if (Number.isInteger(from) && Number.isInteger(to)) return source.slice(from, to);
  return typeof node?.value === "string" ? node.value : "";
}

function isHtmlLineBreak(value) {
  return /^<br\s*\/?\s*>$/iu.test(value.trim());
}

export function infiniteAstFromRemark(root, source, grids = new Map()) {
  const sourceMap = [];
  const collectRanges = (nodes, parentPath = []) => nodes.forEach((node, index) => {
    const path = [...parentPath, index];
    const from = node?.position?.start?.offset;
    const to = node?.position?.end?.offset;
    if (Number.isInteger(from) && Number.isInteger(to)) {
      sourceMap.push({ path, from, to });
    }
    if (!grids.has(from) && Array.isArray(node.children)) collectRanges(node.children, path);
  });
  collectRanges(root.children);

  const inline = (nodes) => {
    const converted = nodes.map((node) => {
    switch (node.type) {
      case "text": return { kind: "text", value: node.value };
      case "emphasis": return { kind: "emphasis", children: inline(node.children) };
      case "strong": return { kind: "strong", children: inline(node.children) };
      case "delete": return { kind: "strike", children: inline(node.children) };
      case "inlineCode": return { kind: "code_inline", value: node.value };
      case "inlineMath": return { kind: "math_inline", value: node.value };
      case "break": return { kind: "hard_break" };
      case "html": {
        const raw = rawSource(node, source);
        return isHtmlLineBreak(raw)
          ? { kind: "hard_break" }
          : { kind: "opaque_inline", syntax: "html", source: raw };
      }
      case "link": return {
        kind: "link",
        href: node.url,
        title: node.title ?? null,
        children: inline(node.children),
      };
      case "linkReference": return {
        kind: "link_reference",
        identifier: node.identifier,
        children: inline(node.children),
      };
      case "footnoteReference": return {
        kind: "footnote_reference",
        identifier: node.identifier,
      };
      case "image": return {
        kind: "image",
        src: node.url,
        alt: node.alt ?? "",
        title: node.title ?? null,
      };
      case "imageReference": return {
        kind: "image_reference",
        identifier: node.identifier,
        alt: node.alt ?? "",
      };
      default: return {
        kind: "opaque_inline",
        syntax: node.type,
        source: rawSource(node, source),
      };
    }
    });
    for (let index = 1; index < converted.length; index += 1) {
      if (converted[index - 1].kind === "hard_break" && converted[index].kind === "text") {
        converted[index].value = converted[index].value.replace(/^\r?\n/u, "");
      }
    }
    return converted;
  };

  const blocks = (nodes) => nodes.map((node) => {
    const grid = ["paragraph", "table"].includes(node.type) && grids.get(node.position?.start.offset);
    if (grid) return { kind: "opaque_block", syntax: "grid_table", source: grid.source };
    switch (node.type) {
      case "paragraph": {
        const children = inline(node.children);
        const placeholder = children.length > 0
          && children.every((child) => child.kind === "text" && /^\s*$/u.test(child.value))
          && children.some((child) => child.value.includes("\u00a0"));
        return { kind: "paragraph", children: placeholder ? [] : children };
      }
      case "heading": return {
        kind: "heading",
        level: node.depth,
        children: inline(node.children),
      };
      case "blockquote": return { kind: "blockquote", children: blocks(node.children) };
      case "code": return {
        kind: "code_block",
        value: node.value,
        language: node.lang ?? null,
        meta: node.meta ?? null,
      };
      case "math": return {
        kind: "math_block",
        value: node.value,
        meta: node.meta ?? null,
      };
      case "thematicBreak": return { kind: "thematic_break" };
      case "list": return {
        kind: "list",
        ordered: node.ordered,
        start: node.start ?? null,
        children: node.children.map((item) => ({
          kind: "list_item",
          checked: item.checked ?? null,
          children: blocks(item.children),
        })),
      };
      case "table": return {
        kind: "table",
        align: node.align ?? [],
        children: node.children.map((row) => ({
          kind: "table_row",
          children: row.children.map((cell) => ({
            kind: "table_cell",
            children: inline(cell.children),
          })),
        })),
      };
      case "definition": return {
        kind: "definition",
        identifier: node.identifier,
        href: node.url,
        title: node.title ?? null,
        source: rawSource(node, source),
      };
      case "footnoteDefinition": return {
        kind: "footnote_definition",
        identifier: node.identifier,
        children: blocks(node.children),
      };
      case "html": {
        const raw = rawSource(node, source);
        const paper = parsePaperBlock(raw);
        if (paper) return { kind: "opaque_block", syntax: paper.tag, source: raw };
        if (/^<!--\s*infinite-editor:empty-line\s*-->$/u.test(raw.trim())) {
          return { kind: "paragraph", children: [] };
        }
        return /^<!--\s*infinite-editor:page-break\s*-->$/u.test(raw.trim())
          ? { kind: "page_break", source: raw }
          : { kind: "opaque_block", syntax: "html", source: /^<table(?=[\s>])[\s\S]*<\/table>$/i.test(node.value.trim()) ? node.value : raw };
      }
      default: return {
        kind: "opaque_block",
        syntax: node.type,
        source: rawSource(node, source),
      };
    }
  });

  return {
    version: INFINITE_AST_VERSION,
    children: blocks(root.children),
    source_map: sourceMap,
  };
}

export function assertInfiniteAst(documentNode) {
  if (documentNode?.version !== INFINITE_AST_VERSION) {
    throw new RangeError(
      `不支持 Infinite AST v${documentNode?.version ?? "unknown"}，需要 v${INFINITE_AST_VERSION}`,
    );
  }
  if (!Array.isArray(documentNode.children)) {
    throw new TypeError("Infinite AST document.children 必须是数组");
  }
  if (documentNode.source_map !== undefined && !Array.isArray(documentNode.source_map)) {
    throw new TypeError("Infinite AST document.source_map 必须是数组");
  }
  return documentNode;
}
