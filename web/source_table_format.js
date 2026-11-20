import { ChangeSet, EditorSelection, EditorState } from '@codemirror/state';
import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';

const startsTable = /^ {0,3}<table(?=[\s>])/i;
const endsTable = /<\/table>\s*$/i;

function visitHtmlBlocks(tree, from, to, visit) {
  tree.iterate({
    from, to,
    enter({ name, node, from: start, to: end }) {
      if (name === 'HTMLBlock' && node.parent?.name === 'Document') visit(start, end);
      return name === 'Document';
    },
  });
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
      visitHtmlBlocks(syntaxTree(transaction.startState), oldFrom, oldTo, start => {
        touchesTable ||= startsTable.test(previous.lineAt(start).text);
      });
      const first = next.lineAt(from).number;
      const last = next.lineAt(to).number;
      for (let lines = next.iterLines(first, last + 1); !touchesTable && !lines.next().done;) {
        touchesTable = startsTable.test(lines.value) || endsTable.test(lines.value);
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
      visitHtmlBlocks(tree, from, to, (start, end) => {
        if (checked.has(start)) return;
        checked.add(start);
        if (!startsTable.test(next.lineAt(start).text) || !endsTable.test(next.lineAt(end).text)) return;
        const result = convert(next.sliceString(start, end));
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
