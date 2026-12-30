import css from "./style.css";
import { markup, authors, readFields, showFields } from "./dialog.js";
import { styles, customTitle, previewText, read, manual, plan, commit } from "./model.js";
import { importItems } from "./engine.js";
import { lookup } from "./lookup.js";

function open(context, checking, close) {
  const sdk = context.api;
  const editor = sdk.window.activeTextEditor;
  if (!editor || !context.hasPermission("document.read")) throw Error("请打开文档并允许插件读取正文");
  const source = editor.document.getText();
  const offset = editor.document.offsetAt(editor.selection.end);
  const { library } = read(source);
  const document = sdk.dom.document;
  const root = document.createElement("dialog");
  root.className = "ie-ref";
  root.setAttribute("aria-label","插入引注");
  root.innerHTML = markup;
  const find = selector => root.querySelector(selector);
  const field = name => find('[name="' + name + '"]');
  const action = name => find('[data-action="' + name + '"]');
  const show = (name, visible) => { find('[data-group="' + name + '"]').hidden = !visible; };
  const status = (text, error = false) => {
    find("[role=status]").textContent = text;
    find("[role=status]").classList.toggle("error",error);
  };
  const report = (issues, summary) => {
    const panel = find(".ref-check");
    panel.classList.toggle("warn", !!issues.length);
    panel.textContent = [summary, ...issues.map(s => "• " + s)].join("\n");
  };
  const option = (select, name, value) => select.add(new document.defaultView.Option(name, value));
  const uuid = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2,"0")).join("");
  let tab, timer, request, noteEditor, busy = false;
  const noteBody = () => noteEditor?.markdown() ?? field("body").value;
  let draft = { id: uuid(), type: "article-journal" };
  let base = draft;
  const saved = new Map();
  const canEdit = context.hasPermission("document.propose");
  const style = field("style"), record = field("record"), placement = field("placement");
  function listStyles() {
    style.replaceChildren();
    for (const [id,[title]] of styles) option(style, title, id);
    if (library.custom) option(style, library.customTitle, "custom");
    style.value = library.style;
  }
  function listItems(id) {
    const query = field("search").value.trim().toLowerCase();
    record.replaceChildren();
    for (const item of library.items) {
      const description = [item.title, authors(item), item.issued?.["date-parts"]?.[0]?.[0]].filter(Boolean).join(" · ");
      if ([description,item.DOI,item.ISBN].join(" ").toLowerCase().includes(query)) option(record,description,item.id);
    }
    if (id && Array.from(record.options).some(o => o.value === id)) record.value = id;
    if (!record.options.length) option(record,query ? "没有匹配的文献" : "请先导入或新建文献","");
  }
  function fill(item) {
    show("fields", !!item);
    if (!item) return;
    base = item;
    const type = field("type");
    if (!Array.from(type.options).some(o => o.value === item.type)) option(type,item.type,item.type);
    type.value = item.type;
    field("author").value = authors(item);
    field("title").value = item.title || "";
    field("identifier").value = item.DOI || item.ISBN || "";
    showFields(root,item.type,item);
  }
  function remember() {
    if (tab === "manual" || !tab || (tab === "existing" && !record.value)) return;
    const item = readFields(root,base);
    if (tab === "new") draft = item;
    else saved.set(item.id,item);
  }
  function prepare(insert) {
    const items = library.items.map(item => saved.get(item.id) || item);
    if (tab === "existing" && record.value) {
      const index = items.findIndex(item => item.id === record.value);
      items[index] = readFields(root,base);
    }
    let insertion;
    if (insert) {
      if (tab === "existing" && !record.value) throw Error("请选择已有文献或导入文献文件");
      const item = readFields(root,base);
      if (!item.title) throw Error("请填写文献标题");
      if (tab === "new") items.push(item);
      insertion = { item, offset, locator:field("locator").value.trim(), placement:placement.value,
        before:field("before").value, after:field("after").value };
    }
    return plan(source,{ ...library, items, style:style.value },insertion);
  }
  function preview(check = false) {
    clearTimeout(timer);
    const box = find(".ref-preview");
    const isManual = tab === "manual";
    show("note", !isManual && !!placement.value);
    show("validation", !isManual);
    if (isManual) {
      previewText(box, noteBody() || "可直接写说明文字，无需提供作者或年份。");
      return;
    }
    if (!check && !field("title").value.trim() && tab === "new") {
      box.textContent = "填写标题后，将在这里显示引文和参考文献。";
      report([], "等待录入文献信息");
      return;
    }
    try {
      const result = prepare(!check);
      if (check) previewText(box, result.entries.join("\n\n") || "还没有文献引用。");
      else {
        const label = placement.value ? field("before").value + result.label + field("after").value : result.label;
        previewText(box, [label,result.entry].filter(Boolean).join("\n\n"));
      }
      const summary = check ? "全文共 " + result.count + " 处引用" : "当前引文与全文";
      report(result.issues, summary + (result.issues.length ? " · " + result.issues.length + " 项提示" : " · 未发现问题"));
    } catch (error) {
      box.textContent = "暂无预览";
      report([error.message],"请检查");
    }
  }
  function switchTab(next) {
    request?.abort();
    if (tab) remember();
    tab = next;
    const free = tab === "manual";
    for (const b of root.querySelectorAll("[data-tab]")) b.setAttribute("aria-pressed", String(b.dataset.tab === tab));
    show("managed",!free);
    if (free && !noteEditor) {
      noteEditor = sdk.dom.mountNoteEditor?.(find(".ref-note-editor"), () => preview());
      if (noteEditor) field("body").hidden = true;
      if (!placement.value && /\[\^f\d+\]/i.test(source)) placement.value = "f";
    }
    show("existing",tab === "existing");
    action("refresh").hidden = action("check").hidden = free;
    placement.options[0].textContent = free ? "跟随文档（新建注释）" : "当前光标处";
    if (!free) fill(tab === "new" ? draft : saved.get(record.value) || library.items.find(item => item.id === record.value));
    status("");
    preview();
    if (free) noteEditor?.focus();
  }
  async function load(file) {
    if (!file || busy) return;
    if (file.size > 8_000_000) throw Error("文件超过 8 MB，请缩小导入范围");
    const text = await file.text();
    if (!root.isConnected) return;
    if (/\.csl$/i.test(file.name)) {
      const title = customTitle(text);
      Object.assign(library, {style:"custom",customTitle:title,custom:text});
      listStyles();
      preview();
      status("已载入 " + title + "。刷新全文或插入后保存。");
    } else {
      const items = importItems(file.name,text).map(item => ({...item,id:uuid()}));
      remember();
      library.items.push(...items);
      field("search").value = "";
      listItems(items[0].id);
      switchTab("existing");
      status("已载入 " + items.length + " 条文献。刷新全文或插入后保存。");
    }
  }
  async function run(name) {
    clearTimeout(timer);
    if (name === "cancel") return close();
    if (busy) return;
    status("");
    if (name === "lookup") {
      if (!context.hasPermission("network")) throw Error("请先在插件管理中允许联网识别");
      request?.abort();
      const controller = request = new AbortController();
      status("正在查询文献…");
      try {
        const item = await lookup(field("identifier").value,controller.signal);
        if (!controller.signal.aborted) {
          fill({id:base.id,...item});
          preview();
          status("已识别，请核对文献字段。");
        }
      } catch (error) { if (!controller.signal.aborted) throw error; }
      return;
    }
    if (name === "check") return preview(tab !== "new" || !field("title").value.trim());
    if (!canEdit) throw Error("请先在插件管理中允许文档修改");
    const next = tab === "manual" ? manual(source,offset,placement.value,noteBody())
      : prepare(name === "insert").markdown;
    busy = true;
    try { await commit(editor,next); close(); }
    finally { busy = false; }
  }
  const fail = error => status(error.message || String(error),true);
  root.onclick = event => {
    const b = event.target.closest("button[data-tab], button[data-action]");
    if (!b) return;
    try {
      if (b.dataset.tab) switchTab(b.dataset.tab);
      else void run(b.dataset.action).catch(fail);
    } catch (error) { fail(error); }
  };
  // Keep edits to library records when searching or selecting another record.
  root.oninput = event => {
    if (event.target.matches("select,[type=file]")) return;
    request?.abort();
    status("");
    if (event.target === field("search")) {
      listItems(record.value);
      fill(saved.get(record.value) || library.items.find(i => i.id === record.value));
    }
    if (tab === "existing" && record.value && event.target !== field("search")) {
      try { remember(); } catch (error) { fail(error); return; }
    }
    clearTimeout(timer);
    timer = setTimeout(preview,180);
  };
  root.onchange = event => {
    const input = event.target;
    if (input === field("file")) {
      void load(input.files[0]).catch(fail);
      input.value = "";
      return;
    }
    if (input === record) fill(saved.get(record.value) || library.items.find(i => i.id === record.value));
    if (input === field("type")) {
      const year = field("year")?.value;
      showFields(root,input.value,base);
      if (year && field("year")) field("year").value = year;
    }
    if (input === style) {
      library.style = style.value;
      if (style.value === "notes" && !placement.value) placement.value = "f";
    }
    if (input.matches("select")) preview();
  };
  root.ondragover = e => { e.preventDefault(); e.stopPropagation(); };
  root.ondrop = e => { e.preventDefault(); e.stopPropagation(); void load(e.dataTransfer.files[0]).catch(fail); };
  root.oncancel = e => { e.preventDefault(); close(); };
  root.onkeydown = e => { if (e.key !== "Escape") e.stopPropagation(); };
  listStyles();
  listItems();
  switchTab(checking ? "existing" : "new");
  if (checking) preview(true);
  document.body.append(root);
  root.showModal();
  if (!checking) field("title").focus({preventScroll:true});
  return () => { clearTimeout(timer); request?.abort(); noteEditor?.dispose(); root.close(); root.remove(); };
}

export function activate(context) {
  const {api} = context;
  api.dom.injectStyle(css);
  api.dom.mount('.ribbon-group[aria-label="论文与引注"] .group-main', container => {
    container.className = "ie-ref-commands";
    for (const [id, label, icon] of [["insert","文献引用","❝"],["check","检查引用","✓"]]) {
      const button = api.dom.document.createElement("button");
      button.className = "ribbon-small";
      button.dataset.command = "infinite.references." + id;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-haspopup", "dialog");
      const glyph = api.dom.document.createElement("span");
      glyph.setAttribute("aria-hidden", "true");
      glyph.textContent = icon;
      button.append(glyph, label);
      button.onmousedown = event => event.preventDefault();
      button.onclick = () => api.commands.executeCommand(button.dataset.command);
      container.append(button);
    }
  });
  let dispose;
  const close = () => { dispose?.(); dispose = null; };
  context.subscriptions.push({dispose:close});
  for (const command of ["insert","check"]) {
    api.commands.registerCommand(command, () => {
      close();
      try { dispose = open(context,command === "check",close); }
      catch (error) { return api.window.showErrorMessage(error.message); }
    });
  }
}
