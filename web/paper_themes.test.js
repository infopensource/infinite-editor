import { parseAuthors, authorsDOM, authorsMarkdown } from "./wysiwyg/markdown/authors.js";
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseMarkdown, parseMarkdownWithMapping, serializeMarkdown } from './wysiwyg/markdown.js';
import { remarkReferenceBackend } from './wysiwyg/markdown/backend.js';

test('abstract supports inline and block wrappers, Markdown, math and safe HTML', () => {
  for (const source of [
    '<abstract>中文 **摘要** and $x^2$.</abstract>',
    '<abstract>\n中文 **摘要** and $x^2$.\n</abstract>',
    '<abstract>\n\n中文 **摘要** and $x^2$.\n\nSecond paragraph.\n\n</abstract>',
  ]) {
    const document = parseMarkdown(source);
    assert.equal(document.firstChild.type.name, 'abstract');
    assert.equal(document.firstChild.firstChild.type.name, 'paragraph');
    assert.ok(document.firstChild.textContent.includes('中文 摘要'));
    const restored = parseMarkdown(serializeMarkdown(document));
    assert.ok(restored.eq(document), serializeMarkdown(document));
  }
  const document = parseMarkdown('<abstract>\n\n<script>alert(1)</script>\n\n</abstract>');
  assert.equal(document.firstChild.firstChild.type.name, 'opaque_block');
});

test('abstract markup in code and incomplete or attributed tags remains literal', () => {
  for (const source of [
    '```html\n<abstract>Literal</abstract>\n```',
    '`<abstract>Literal</abstract>`',
    '<abstract onclick="evil()">Not accepted</abstract>',
    '<abstract title="Title" onclick="evil()">Not accepted</abstract>',
    '<abstract>\n\nUnclosed',
    '<abstract>outer <abstract>nested</abstract></abstract>',
  ]) {
    const document = parseMarkdown(source);
    assert.notEqual(document.firstChild.type.name, 'abstract');
  }
});

test('abstract preserves source ranges and cursor mapping before, inside and after it', () => {
  const source = '# Title\n\n<abstract title="Alpha">\n\nAlpha **beta** 中文 $x$.\n\nSecond paragraph.\n\n</abstract>\n\n## Introduction\n\nAfter abstract.';
  const { document, mapper, ast } = parseMarkdownWithMapping(source);
  assert.equal(ast.children[1].syntax, 'abstract');
  assert.equal(source.slice(ast.source_map.find(range => range.path.join('.') === '1').from, ast.source_map.find(range => range.path.join('.') === '1').to), ast.children[1].source);
  for (const text of ['Title', 'Alpha', 'beta', '中文', 'Second', 'Introduction', 'After']) {
    const from = source.indexOf(text, text === 'Title' ? 0 : source.indexOf('>')) + 1;
    const position = mapper.sourceToProseMirror(from);
    assert.equal(mapper.proseMirrorToSource(position), from, text);
    assert.ok(document.textBetween(position, position + text.length - 1).startsWith(text.slice(1)), `${text}: ${position}`);
  }
});

test('abstract resolves references defined outside the wrapper', () => {
  const document = parseMarkdown('<abstract>\n\nSee [paper][ref] and note[^f1].\n\n</abstract>\n\n[ref]: https://example.org\n\n[^f1]: A note.');
  const paragraph = document.firstChild.firstChild;
  assert.equal(paragraph.child(1).marks[0].attrs.href, 'https://example.org');
  let footnote = false;
  paragraph.descendants(node => { if (node.type.name === 'footnote_reference') footnote = true; });
  assert.ok(footnote);
});

test('many abstracts are independent blocks with bounded parser nesting', () => {
  const source = Array.from({ length: 300 }, (_, index) => `<abstract>Summary ${index}.</abstract>`).join('\n\n');
  const ast = remarkReferenceBackend.parse(source);
  assert.equal(ast.children.length, 300);
  assert.ok(ast.children.every(node => node.syntax === 'abstract'));
  const document = parseMarkdown(source);
  assert.equal(document.childCount, 300);
});

test('abstract title attributes round-trip with entities, Unicode and a default fallback', () => {
  const source = `<abstract title='研究 &amp; "发现" &lt;α&gt;'>**内容**</abstract>`;
  const document = parseMarkdown(source);
  assert.equal(document.firstChild.attrs.title, '研究 & "发现" <α>');
  const markdown = serializeMarkdown(document);
  assert.match(markdown, /title="研究 &amp; &quot;发现&quot; &lt;α&gt;"/u);
  assert.ok(parseMarkdown(markdown).eq(document));
  assert.equal(parseMarkdown('<abstract title="">Body</abstract>').firstChild.attrs.title, null);
});

test('author names and affiliations survive rich editing and map to Markdown', () => {
  const source = '# Study\n\n<author>\n\n**Lin Chen¹**, Sam Lee²\n\n¹ Example University\n\n[Correspondence](mailto:editor@example.org)\n\n</author>\n\n<abstract>Summary</abstract>';
  const { document, mapper } = parseMarkdownWithMapping(source);
  const byline = document.child(1);
  assert.equal(byline.type.name, 'author');
  assert.equal(byline.child(0).textContent, 'Lin Chen¹, Sam Lee²');
  assert.equal(byline.child(1).textContent, '¹ Example University');
  const sourcePosition = source.indexOf('Example University') + 2;
  assert.equal(mapper.proseMirrorToSource(mapper.sourceToProseMirror(sourcePosition)), sourcePosition);
  assert.ok(parseMarkdown(serializeMarkdown(document)).eq(document));
  assert.equal(document.child(2).type.name, 'abstract');
});

test('author syntax is recognized as a standalone wrapper and literal in code', () => {
  assert.equal(parseMarkdown('<author>Lin Chen</author>').firstChild.type.name, 'author');
  assert.equal(parseMarkdown('<author>\n\n</author>').firstChild.type.name, 'author');
  assert.equal(parseMarkdown('An example: `<author>Lin Chen</author>`.').firstChild.type.name, 'paragraph');
  assert.notEqual(parseMarkdown('<author onclick="evil()">Lin Chen</author>').firstChild.type.name, 'author');
  assert.equal(parseMarkdown('<abstract>Unclosed.\n\n<author>Lin Chen</author>').lastChild.type.name, 'author');
});

test('structured bylines preserve shared affiliations when reordered', () => {
  const markup = '<authors>\n<author name="Chen &amp; Li" affiliations="uni, lab" email="chen@example.org" />\n'
    + '<author name="Sam Lee" affiliations="lab" />\n\n'
    + '<affiliation id="uni" name="Example University" />\n'
    + '<affiliation id="lab" name="Example Institute" />\n</authors>';
  const doc = parseMarkdown(markup);
  assert.equal(doc.firstChild.type.name, 'authors');
  assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
  const data = doc.firstChild.attrs.data;
  assert.equal(data.people[0].name, 'Chen & Li');
  assert.ok(JSON.stringify(authorsDOM(data)).includes('1,2,*'));
  const reordered = { ...data, people: [...data.people].reverse() };
  const output = authorsDOM(reordered);
  assert.deepEqual(output[2], ['p', 'Sam Lee', ['sup', '1'], ', ', 'Chen & Li', ['sup', '2,1,*']]);
  assert.deepEqual(output[3], ['p', ['sup', '1'], ' Example Institute']);
  assert.deepEqual(parseMarkdown(authorsMarkdown(reordered)).firstChild.attrs.data, reordered);
  assert.equal(parseAuthors('<author name="Chen" affiliations="missing" />'), null);
  assert.equal(parseAuthors('<author name="Chen" email="chen@example.org?subject=Injected" />'), null);
  assert.equal(parseAuthors('<author name="Chen" onclick="x" />'), null);
});

test('Agent cover survives review and rich text round trip before the original body', async () => {
  const { coverProposal } = await import('../plugins/infinite-agent/src/formatting.js');
  const { planEdits, editedMarkdown } = await import('./plugins/document.js');
  const input = { text: '示例大学 *研究*', size_pt: 22, bold: true, align: 'center' };
  const snapshot = { markdown: '# 正文', selection: { anchor: 2, head: 2 } };
  const { edits } = coverProposal({ lines: [input] });
  const planned = planEdits(snapshot, 'document', edits, { reviewResources: true });
  const doc = parseMarkdown(editedMarkdown(snapshot.markdown, planned));
  assert.equal(doc.firstChild.textContent, input.text);
  assert.equal(doc.firstChild.attrs.textAlign, 'center');
  assert.equal(doc.firstChild.firstChild.marks.find(mark => mark.type.name === 'font_size').attrs.value, '22');
  assert.equal(doc.child(1).type.name, 'page_break');
  assert.equal(doc.lastChild.textContent, '正文');
  assert.ok(parseMarkdown(serializeMarkdown(doc)).eq(doc));
  assert.throws(() => coverProposal({ lines: [{ ...input, text: '标题\n# 正文' }] }));
});
