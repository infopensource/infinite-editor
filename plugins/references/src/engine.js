import CSL from "citeproc";
import { Cite } from "@citation-js/core";
import "@citation-js/plugin-bibtex";
import "@citation-js/plugin-ris";

// Keep CSL emphasis distinct from literal Markdown punctuation in metadata.
// Escape before adding the emphasis delimiters, including for custom styles.
CSL.Output.Formats.infinite = {
  ...CSL.Output.Formats.text,
  text_escape: value => String(value ?? "").replace(/[\\*_\x60<>~$|&]/gu, "\\$&"),
  "@font-style/italic": "*%%STRING%%*",
  "@font-style/oblique": "*%%STRING%%*",
  "@font-weight/bold": "**%%STRING%%**",
};

// All parsing is local. Do not pass arbitrary identifiers or URLs to Cite.
export function importItems(name, text) {
  const input = text.replace(/^\uFEFF/, "").trim();
  let items;
  if (/\.json$/i.test(name)) {
    const data = JSON.parse(input);
    items = Array.isArray(data) ? data : [data];
  } else if (/\.(bib|bibtex|ris)$/i.test(name)) {
    items = new Cite(input).data;
  }
  if (!items?.length || items.some(item => !item?.type || typeof item.title !== "string")) {
    throw Error("未找到带类型和标题的文献，请检查文件格式。");
  }
  return items.map(({ _graph, ...item }) => item);
}

export function formatReferences(xml, locales, items, occurrences) {
  if (!occurrences.length) return { labels: [], entries: [], ids: [] };
  const records = new Map(items.map(item => [item.id, item]));
  const engine = new CSL.Engine({
    retrieveLocale: lang => locales[lang.split("-")[0]] || locales.en,
    retrieveItem: id => structuredClone(records.get(id)),
  }, xml);
  engine.setOutputFormat("infinite");
  const citations = occurrences.map(({ id, locator, note }, i) => ({
    citationID: "c" + i,
    citationItems: [{ id, ...(locator && { locator, label: "page" }) }],
    properties: { noteIndex: note || 0 },
  }));
  const rendered = new Map(engine.rebuildProcessorState(citations, "infinite")
    .map(([key, , label]) => [key, label.trim()]));
  const labels = citations.map(c => rendered.get(c.citationID));
  if (labels.some(label => !label || label.includes("CSL STYLE ERROR"))) {
    throw Error("无法生成引文，请检查样式和文献信息。");
  }
  const bibliography = engine.makeBibliography();
  return { labels, ids: bibliography ? bibliography[0].entry_ids.map(group => group[0]) : [], entries: bibliography ? bibliography[1].map(entry => entry.trim()) : [] };
}
