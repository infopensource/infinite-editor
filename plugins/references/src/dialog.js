export const markup = `
<header><h2>插入引注</h2><button data-action="cancel" aria-label="关闭">×</button></header>
<nav aria-label="引注方式"><button data-tab="new">新建文献</button><button data-tab="existing">已有文献</button><button data-tab="manual">手动引注</button></nav>
<div class="ref-content">
<section>
  <div data-group="managed">
    <label>引用格式<select name="style"></select></label>
    <label class="ref-import">导入文献或样式 · 拖入 .bib / .ris / .json / .csl
      <input type="file" accept=".bib,.bibtex,.ris,.json,.csl" name="file" aria-label="导入文献或样式">
    </label>
    <div data-group="existing">
      <label>文档文献库<input name="search" type="search" placeholder="搜索标题、作者、DOI"></label>
      <select name="record" aria-label="选择已有文献"></select>
    </div>
    <div data-group="fields">
      <label>文献类型<select name="type"><option value="article-journal">期刊论文</option><option value="book">专著</option><option value="paper-conference">会议论文</option><option value="thesis">学位论文</option><option value="webpage">网页</option></select></label>
      <div class="ref-row"><label>DOI / ISBN<input name="identifier" placeholder="输入 DOI 或 ISBN"></label><button data-action="lookup">识别</button></div>
      <small>仅识别时向 Crossref 或 Open Library 发送标识符。</small>
      <label>作者<input name="author" placeholder="多位作者以分号分隔，英文名可写成 Last, First"></label>
      <label>标题<input name="title" placeholder="文献标题" required></label>
      <div data-biblio></div>
    </div>
    <label>引用页码<input name="locator" placeholder="本次引用的页码，例如 48"></label>
  </div>
  <label>插入位置<select name="placement"><option value="">当前光标处</option><option value="f">新建脚注</option><option value="e">新建尾注</option></select></label>
  <div data-group="note"><label>引文前的说明<input name="before" placeholder="例如 参见"></label><label>引文后的说明<input name="after" placeholder="可继续写作者的解释"></label></div>
  <div data-group="manual"><div class="ref-note-editor"></div><textarea aria-label="引注内容" name="body" rows="6" placeholder="注释内容"></textarea></div>
</section>
<aside>
  <h3>引注预览</h3><div class="ref-preview" aria-live="polite"></div>
  <div data-group="validation"><h3>引用检查</h3><div class="ref-check"></div></div>
  <p role="status"></p>
</aside>
</div>
<footer><button data-action="check">检查引用</button><button data-action="refresh">刷新全文</button>
<button data-action="cancel">取消</button><button data-action="insert">插入</button></footer>`;

const extraFields = {
  "article-journal": [["container-title","期刊名称"],["year","出版年份"],["volume","卷"],["issue","期"],["page","文献页码"]],
  book: [["publisher","出版社"],["publisher-place","出版地"],["year","出版年份"],["edition","版次"]],
  "paper-conference": [["container-title","会议论文集"],["year","出版年份"],["publisher","出版社"],["page","文献页码"]],
  thesis: [["publisher","学位授予单位"],["publisher-place","所在地"],["year","年份"],["genre","学位类型"]],
  webpage: [["container-title","网站名称"],["URL","网址"],["year","发布日期（年）"],["accessed","访问日期","date"]],
};

export function showFields(root, type, record) {
  const panel = root.querySelector("[data-biblio]");
  panel.replaceChildren();
  for (const [key, label, inputType] of extraFields[type] || []) {
    const container = root.ownerDocument.createElement("label");
    const input = root.ownerDocument.createElement("input");
    input.type = inputType || "text";
    input.name = key;
    input.value = key === "year" ? record.issued?.["date-parts"]?.[0]?.[0] ?? ""
      : key === "accessed" ? record.accessed?.["date-parts"]?.[0]?.map(v => String(v).padStart(2, "0")).join("-") ?? ""
      : record[key] ?? "";
    container.append(label, input);
    panel.append(container);
  }
}

export function authors(record) {
  return (record.author || []).map(a => a.literal || [a.family,a.given].filter(Boolean).join(", ")).join("；");
}

export function readFields(root, base) {
  const value = name => root.querySelector('[name="' + name + '"]')?.value.trim() || "";
  const item = { ...base, type:value("type"), title:value("title") };
  if (authors(base) !== value("author")) {
    item.author = value("author").split(/[；;]/).map(s => s.trim()).filter(Boolean).map(name => {
      const [family, ...given] = name.split(/,\s*/);
      return given.length ? {family, given:given.join(" ")} : {literal:name};
    });
  }
  const year = value("year");
  if (year && !/^\d{4}$/.test(year)) throw Error("请填写四位年份");
  if (year !== String(base.issued?.["date-parts"]?.[0]?.[0] ?? "")) {
    if (year) item.issued = {"date-parts":[[Number(year)]]};
    else delete item.issued;
  }
  for (const [key] of extraFields[item.type] || []) {
    if (key === "year") continue;
    if (!value(key)) delete item[key];
    else item[key] = key === "accessed" ? { "date-parts":[value(key).split("-").map(Number)] } : value(key);
  }
  const id = value("identifier").replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*|isbn(?:-1[03])?:?\s*)/i, "");
  if (id !== (base.DOI || base.ISBN || "")) {
    delete item.DOI; delete item.ISBN;
    if (id) item[id.startsWith("10.") ? "DOI" : "ISBN"] = id;
  }
  return item;
}
