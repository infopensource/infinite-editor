import { Position, Range, Selection, Uri, EndOfLine } from '../../packages/plugin-sdk/types.js';

export function textDocument(snapshot) {
  const value = snapshot.markdown, starts = [0];
  for (let i = 0; i < value.length; i++) if (value[i] === '\n') starts.push(i + 1);
  const lineText = line => value.slice(starts[line], line + 1 < starts.length ? starts[line + 1] - 1 : value.length).replace(/\r$/, '');
  const validatePosition = position => {
    const line = Math.max(0, Math.min(starts.length - 1, position.line));
    return new Position(line, Math.max(0, Math.min(lineText(line).length, position.character)));
  };
  const offsetAt = position => { const valid = validatePosition(position); return starts[valid.line] + valid.character; };
  const positionAt = offset => {
    offset = Math.max(0, Math.min(value.length, offset));
    let low = 0, high = starts.length;
    while (low + 1 < high) { const middle = (low + high) >> 1; if (starts[middle] <= offset) low = middle; else high = middle; }
    return validatePosition(new Position(low, offset - starts[low]));
  };
  const uri = snapshot.uri ? Uri.parse(snapshot.uri) : new Uri('infinite', 'document', `/${snapshot.documentRevision}/${snapshot.name || 'document.md'}`);
  return {
    uri, fileName: snapshot.name || 'document.md', languageId: 'markdown', version: snapshot.editRevision,
    isUntitled: uri.scheme !== 'file', isDirty: snapshot.isDirty ?? true, isClosed: false,
    eol: value.includes('\r\n') ? EndOfLine.CRLF : EndOfLine.LF, lineCount: starts.length,
    getText: range => range ? value.slice(offsetAt(range.start), offsetAt(range.end)) : value,
    offsetAt, positionAt, validatePosition,
    validateRange: range => new Range(validatePosition(range.start), validatePosition(range.end)),
    lineAt(line) {
      line = typeof line === 'number' ? line : line.line;
      if (!Number.isInteger(line) || line < 0 || line >= starts.length) throw new RangeError('行号超出文档范围');
      const text = lineText(line), first = text.search(/\S/), range = new Range(line, 0, line, text.length);
      return { lineNumber: line, text, range, rangeIncludingLineBreak: line + 1 < starts.length ? new Range(range.start, new Position(line + 1, 0)) : range,
        firstNonWhitespaceCharacterIndex: first < 0 ? text.length : first, isEmptyOrWhitespace: first < 0 };
    },
  };
}

export function activeTextEditor(host, current, target) {
  if (!current()) throw new Error('插件能力已撤销');
  let snapshot;
  try { snapshot = host?.editor.snapshot(); } catch { return undefined; }
  if (!snapshot) return undefined;
  const document = textDocument(snapshot);
  const apply = edits => {
    if (!current()) throw new Error('插件能力已撤销');
    const planned = edits.map(edit => ({ from: document.offsetAt(edit.range.start), to: document.offsetAt(edit.range.end), insert: edit.newText }))
      .sort((a, b) => a.from - b.from || a.to - b.to);
    for (let i = 0; i < planned.length; i++) {
      const edit = planned[i];
      if (i && planned[i - 1].to > edit.from) throw new Error('修改范围重叠');
      if (typeof edit.insert !== 'string') throw new TypeError('修改内容必须为字符串');
      for (const offset of [edit.from, edit.to]) if (offset > 0 && /[\uD800-\uDBFF]/u.test(snapshot.markdown[offset - 1]) && /[\uDC00-\uDFFF]/u.test(snapshot.markdown[offset])) throw new Error('修改不能拆分 Unicode 字符');
    }
    // Coalesce adjacent edits for the editor's atomic Markdown transaction API.
    const merged = [];
    for (const edit of planned) {
      const last = merged.at(-1);
      if (last && last.to === edit.from) { last.to = edit.to; last.insert += edit.insert; } else merged.push({ ...edit });
    }
    if (!merged.length) return true;
    const live = host.editor.snapshot();
    if (live.documentRevision !== snapshot.documentRevision || live.editRevision !== snapshot.editRevision || live.markdown !== snapshot.markdown) return false;
    return host.editor.apply(snapshot, merged)?.ok === true;
  };
  let selection = new Selection(document.positionAt(snapshot.selection.anchor), document.positionAt(snapshot.selection.head));
  return {
    document, viewColumn: 1, options: {},
    get selection() { return selection; },
    set selection(value) { if (!current()) throw new Error('插件能力已撤销'); selection = value; target?.InfiniteMarkdownEditor?.setDocumentSelection(document.offsetAt(value.anchor), document.offsetAt(value.active)); },
    get selections() { return [selection]; },
    set selections(values) { if (values.length !== 1) throw new Error('当前编辑器只支持一个选区'); this.selection = values[0]; },
    edit(callback) {
      const edits = [];
      callback({ replace: (range, newText) => edits.push({ range, newText }), insert: (position, newText) => edits.push({ range: new Range(position, position), newText }), delete: range => edits.push({ range, newText: '' }),
        setEndOfLine: eol => edits.push({ range: new Range(new Position(0, 0), document.positionAt(snapshot.markdown.length)), newText: snapshot.markdown.replace(/\r?\n/g, eol === EndOfLine.CRLF ? '\r\n' : '\n') }) });
      return Promise.resolve(apply(edits));
    },
    applyEdits: apply,
    revealRange(range) { this.selection = new Selection(range.start, range.end); },
  };
}
