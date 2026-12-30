import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { importItems } from "../src/engine.js";
import { lookup } from "../src/lookup.js";
import { readReferences } from "../src/document.js";
import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";

const parser = unified().use(remarkParse).use(remarkGfm);
const read = source => readReferences(parser.parse(source));
function session(t, source) {
  const dom = new JSDOM("<body></body>");
  const doc = globalThis.document = dom.window.document;
  globalThis.DOMParser = dom.window.DOMParser;
  dom.window.HTMLDialogElement.prototype.showModal = function() { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function() { this.open = false; };
  const commands = new Map(), subscriptions = [];
  const pkg = JSON.parse(readFileSync(new URL("../dist/infinite.references.infplugin.json",import.meta.url)));
  const module = { exports:{} };
  new Function("module","exports",pkg.files[pkg.entry])(module,module.exports);
  const editor = {
    selection:{end:source.length}, document:{getText:()=>source,positionAt:i=>i,offsetAt:i=>i},
    edit(callback) {
      callback({replace(range,value){ source=source.slice(0,range.start)+value+source.slice(range.end); }});
      return true;
    },
  };
  module.exports.activate({ subscriptions, hasPermission:()=>true, api:{
    dom:{ document:doc,injectStyle(){},mount(){} },
    window:{activeTextEditor:editor,showErrorMessage(message){throw Error(message);}},
    commands:{registerCommand:(key,handler)=>commands.set(key,handler)},
  }});
  t.after(()=>{for(const item of subscriptions) item.dispose();dom.window.close();});
  const find = s => doc.querySelector(s);
  const click = async action => {
    find('[data-action="'+action+'"]').click();
    await new Promise(resolve=>setTimeout(resolve,0));
  };
  const set = (name,value) => {
    const field=find('[name="'+name+'"]');
    field.value=value;
    field.dispatchEvent(new dom.window.Event("change",{bubbles:true}));
  };
  return {find, set, click, get source(){return source;}, editor, open:()=>commands.get("insert")()};
}

test("independent plugin generates a mixed footnote and switches all embedded styles",async t=>{
  const s=session(t,"正文");
  s.open();
  s.set("type","book");
  s.set("title","甲书");
  s.set("author","张三");
  s.set("year","2020");
  s.set("placement","f");
  s.set("before","参见");
  s.set("after","。作者说明。");
  await s.click("insert");
  assert.match(s.source,/\[\^f1\]: 参见.+。作者说明。/);
  for(const style of ["gb","apa","authorDate","ieee","mla","chicago","notes","vancouver"]) {
    s.open();
    s.set("style",style);
    await s.click("refresh");
    const doc=read(s.source);
    assert.equal(doc.library.style,style);
    assert.equal(doc.rows.length,2);
    assert.equal(doc.citations.length,1);
    assert.match(s.source,/。作者说明。/);
  }
  s.editor.selection.end=1;
  s.open();
  s.find('[data-tab="existing"]').click();
  await s.click("insert");
  assert.equal(read(s.source).citations.length,2);
  assert.equal(read(s.source).library.items.length,1);
});

test("manual notes never create library metadata",async t=>{
  const s=session(t,"正文");
  s.open(); s.find('[data-tab="manual"]').click();
  s.set("body","我在 2024 年看到 [1]。");
  await s.click("insert");
  assert.equal(s.source,"正文[^1]\n\n[^1]: 我在 2024 年看到 [1]。");
  s.open(); await s.click("check");
  assert.match(s.find(".ref-check").textContent,/未发现问题/);
});

test("BibTeX, RIS and JSON files are parsed locally",()=>{
  for(const [name,text] of [["a.bib","@book{key,title={Hello},year={2024}}"],["a.ris","TY  - BOOK\nTI  - Hello\nER  -"],["a.json",'[{"type":"book","title":"Hello"}]']]) {
    assert.equal(importItems(name,text)[0].title,"Hello");
  }
});

test("DOI/ISBN lookups send only the identifier and reject invalid ISBNs",async()=>{
  const request=async url=>({ok:true,json:async()=>url.startsWith("https://api.crossref.org/works/10.1234%2Fabc")?
    {message:{type:"journal-article",title:["期刊"]}}:url.endsWith("ISBN:9780306406157")?
    {"ISBN:9780306406157":{title:"书名",publish_date:"1999"}}:{}});
  assert.equal((await lookup("https://doi.org/10.1234/abc",null,request)).title,"期刊");
  assert.equal((await lookup("978-0-306-40615-7",null,request)).title,"书名");
  await assert.rejects(lookup("9780306406158",null,request),/有效/);
});

test("large custom CSL survives compression and the bundled file picker",async t=>{
  const s=session(t,"正文");
  s.open();
  const file = s.find('[name="file"]');
  const xml=readFileSync(new URL("../csl/apa.csl",import.meta.url),"utf8");
  Object.defineProperty(file,"files",{value:[{name:"apa.csl",size:xml.length,text:async()=>xml}]});
  file.dispatchEvent(new document.defaultView.Event("change",{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(s.find("[name=style]").value,"custom");
  s.set("title","测试");
  s.set("author","张三");
  s.set("year","2025");
  await s.click("insert");
  assert.equal(read(s.source).library.custom,xml);
  assert.ok(s.source.length<50000);
  s.open();
  await s.click("refresh");
  assert.equal(read(s.source).library.custom,xml);
});

test("CSL emphasis survives preview, citation and bibliography refresh without interpreting literal stars", async t => {
  const s = session(t, "正文");
  s.open();
  const xml = '<style xmlns="http://purl.org/net/xbiblio/csl" version="1.0" class="note"><info><title>Mixed marks</title><id>urn:test</id></info><citation><layout><text variable="title" font-style="italic"/><text variable="volume" prefix=", " font-weight="bold"/></layout></citation><bibliography><layout><text variable="title" font-style="italic"/></layout></bibliography></style>';
  const file = s.find('[name="file"]');
  Object.defineProperty(file, "files", {value:[{name:"mixed.csl",size:xml.length,text:async()=>xml}]});
  file.dispatchEvent(new document.defaultView.Event("change",{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,0));
  s.set("type", "article-journal");
  s.set("title", "A *literal* title");
  s.set("volume", "12");
  s.set("placement", "f");
  await s.click("check");
  assert.equal(s.find(".ref-preview em")?.textContent, "A *literal* title");
  assert.equal(s.find(".ref-preview strong")?.textContent, "12");
  await s.click("insert");
  const inserted = s.source;
  const tree = parser.parse(inserted);
  const citation = tree.children.find(n => n.type === "footnoteDefinition").children[0].children.find(n => n.type === "link");
  assert.deepEqual(citation.children.map(n => n.type), ["emphasis","text","strong"]);
  assert.equal(citation.children[0].children[0].value, "A *literal* title");
  assert.equal(tree.children.find(n => n.children?.[0]?.url === "#ie-bib-1").children[0].children[0].type, "emphasis");
  s.open();
  await s.click("refresh");
  assert.equal(s.source, inserted);
});
