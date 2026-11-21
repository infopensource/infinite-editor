import { ChangeSet, EditorSelection, EditorState } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { gridLine, startsGrid } from './wysiwyg/tables/grid.js';

const startsTable = /^ {0,3}<table(?=[\s>])/i;
const endsTable = /<\/table>\s*$/i;
const containers = new Set(['Document', 'Blockquote', 'BulletList', 'OrderedList', 'ListItem']);

export const gridTableMarkdown = {
  defineNodes: [{ name: 'GridTable', block: true }],
  parseBlock: [{
    name: 'GridTable',
    before: 'SetextHeading',
    parse(context, line) {
      if (line.indent - line.baseIndent > 3 || !startsGrid(line.text.slice(line.pos))) return false;
      const start = context.lineStart + line.pos;
      while (context.nextLine() && gridLine(line.text.slice(line.pos))) {}
      context.addElement(context.elt('GridTable', start, context.prevLineEnd()));
      return true;
    },
  }],
};

function visitTables(tree, from, to, visit) {
  tree.iterate({
    from, to,
    enter({ name, node, from: start, to: end }) {
      if (name === 'GridTable' || (name === 'HTMLBlock' && node.parent?.name === 'Document')) visit(start, end, name === 'GridTable');
      return containers.has(name);
    },
  });
}

function convertBlock(raw, grid, convert) {
  if (!grid || !/\n[> \t]/.test(raw)) return convert(raw, grid);
  const lines = raw.split('\n');
  const prefixes = lines.map((line, index) => index ? /^[> \t]*/.exec(line)[0] : '');
  const result = convert(lines.map((line, index) => line.slice(prefixes[index].length)).join('\n'), true);
  if (!result) return null;
  const prefix = prefixes[1] ?? '';
  return {
    markdown: result.markdown.replaceAll('\n', '\n' + prefix),
    mapOffset(offset) {
      let remaining = offset, removed = 0;
      for (const [index, line] of lines.entries()) {
        removed += Math.min(remaining, prefixes[index].length);
        if (remaining <= line.length) break;
        remaining -= line.length + 1;
      }
      const target = result.mapOffset(offset - removed);
      return target + (result.markdown.slice(0, target).split('\n').length - 1) * prefix.length;
    },
  };
}

export function sourceTableFormat(createConverter) {
  return EditorState.transactionFilter.of(transaction => {
    if (!transaction.docChanged || transaction.isUserEvent('undo') || transaction.isUserEvent('redo')
      || transaction.isUserEvent('input.type.compose')) return transaction;

    const previous = transaction.startState.doc;
    const next = transaction.newDoc;
    const affected = [];
    transaction.changes.iterChangedRanges((oldFrom, oldTo, from, to) => {
      let touchesTable = false;
      visitTables(syntaxTree(transaction.startState), oldFrom, oldTo, (start, _end, grid) => {
        touchesTable ||= grid || startsTable.test(previous.lineAt(start).text);
      });
      const first = next.lineAt(from).number;
      const last = next.lineAt(to).number;
      for (let lines = next.iterLines(first, last + 1); !touchesTable && !lines.next().done;) {
        touchesTable = startsTable.test(lines.value) || endsTable.test(lines.value) || startsGrid(lines.value);
      }
      if (touchesTable) affected.push({ from, to });
    });
    if (!affected.length) return transaction;

    const convert = createConverter(() => next.toString());
    if (!convert) return transaction;
    const last = affected.at(-1).to;
    const tree = ensureSyntaxTree(transaction.state, next.lineAt(last).to, 20) ?? syntaxTree(transaction.state);
    const checked = new Set();
    const rewrites = [];
    for (const { from, to } of affected) {
      visitTables(tree, from, to, (start, end, grid) => {
        if (checked.has(start)) return;
        checked.add(start);
        if (!grid && (!startsTable.test(next.lineAt(start).text) || !endsTable.test(next.lineAt(end).text))) return;
        const result = convertBlock(next.sliceString(start, end), grid, convert);
        if (result) rewrites.push({ from: start, to: end, insert: result.markdown, mapOffset: result.mapOffset });
      });
    }
    if (!rewrites.length) return transaction;

    const changes = ChangeSet.of(rewrites, next.length);
    const map = position => {
      const block = rewrites.find(({ from, to }) => from < position && position < to);
      return block ? changes.mapPos(block.from, -1) + block.mapOffset(position - block.from) : changes.mapPos(position);
    };
    const selection = transaction.newSelection;
    const ranges = selection.ranges.map(range => EditorSelection.range(map(range.anchor), map(range.head)));
    return [transaction, {
      changes,
      selection: EditorSelection.create(ranges, selection.mainIndex),
      annotations: isolateHistory.of('full'),
      sequential: true,
    }];
  });
}
