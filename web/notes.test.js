import assert from 'node:assert/strict';
import test from 'node:test';
import { footnoteSourceSpacers, noteKind, noteLabel, planNotePages } from './notes.js';

test('unmarked notes default to endnotes and explicit identifiers override either default', () => {
  for (const id of ['1', 'plain', 'footnote', 'f-name', 'e-name']) {
    assert.equal(noteKind(id), 'endnote');
    assert.equal(noteKind(id, 'footnote'), 'footnote');
  }
  assert.equal(noteKind('f1'), 'footnote');
  assert.equal(noteKind('F42', 'endnote'), 'footnote');
  assert.equal(noteKind('e1', 'footnote'), 'endnote');
});

test('source-only gaps between and after trailing footnotes leave authored body blanks visible', () => {
  const blocks = [
    ['text', 'body'], ['blank', 'before'], ['note', 'f1'], ['blank', 'between'],
    ['note', 'f2'], ['blank', 'before next body'], ['text', 'body 2'], ['blank', 'body blank'],
    ['note', 'f3'], ['blank', 'tail'],
  ];
  const hidden = footnoteSourceSpacers(blocks, ([kind]) => kind === 'note', ([kind]) => kind === 'blank');
  assert.deepEqual(hidden.map(([, label]) => label), ['between', 'tail']);
});

const note = (id, heights) => ({ id, units: heights.map(height => ({ height })) });
const block = (top, bottom, notes = []) => ({ top, bottom, notes });
test('reserves short notes with their reference and deduplicates repeated references', () => {
  const notes = new Map([['f1', note('f1', [20])]]);
  const pages = planNotePages([block(0, 60), block(60, 90, ['f1']), block(90, 120, ['f1'])], notes, 100);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].end, 1);
  assert.equal(pages[1].segments.length, 1);
  assert.equal(pages[1].segments[0].top, 80);
  assert.equal(pages[1].segments[0].note.id, 'f1');
});

test('long notes start on the reference page and continue without losing any measured lines', () => {
  const notes = new Map([['f1', note('f1', [20, 20, 20, 20, 20, 20, 20])]]);
  const pages = planNotePages([block(0, 40, ['f1']), block(40, 80)], notes, 100);
  assert.equal(pages[0].segments[0].from, 0);
  assert.equal(pages[0].segments[0].to, 1);
  const segments = pages.flatMap(page => page.segments);
  assert.equal(segments.reduce((sum, segment) => sum + segment.to - segment.from, 0), 7);
  for (const page of pages) {
    assert.ok(page.bodyHeight <= (page.segments[0]?.top ?? 100));
    for (const segment of page.segments) assert.ok(segment.top >= 0 && segment.top + segment.height <= 100);
  }
});

test('multiple notes start on their shared reference page; unresolved references stay harmless', () => {
  const notes = new Map([['f1', note('f1', [20, 20, 20, 20])], ['f2', note('f2', [20, 20, 20, 20])]]);
  const pages = planNotePages([block(0, 40, ['f1', 'f2', 'missing'])], notes, 100);
  assert.deepEqual(pages[0].segments.map(segment => segment.note.id), ['f1', 'f2']);
  assert.equal(pages.flatMap(page => page.segments).reduce((sum, segment) => sum + segment.height, 0), 160);
});

test('explicit page breaks preserve note placement and a trailing blank page', () => {
  const notes = new Map([['f1', note('f1', [20])]]);
  const pages = planNotePages([block(0, 20, ['f1']), { ...block(20, 20), forcePageBreakAfter: true }], notes, 100);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].segments[0].top, 80);
  assert.equal(pages[1].segments.length, 0);
});

test('several short notes sharing a line can continue when their combined height exceeds the space', () => {
  const notes = new Map([['f1', note('f1', [20, 20])], ['f2', note('f2', [20, 20])]]);
  const pages = planNotePages([block(0, 40, ['f1', 'f2'])], notes, 100);
  assert.equal(pages.length, 2);
  assert.equal(pages[0].segments.length, 2);
  assert.equal(pages.flatMap(page => page.segments).reduce((sum, segment) => sum + segment.height, 0), 80);
});

test('oversized indivisible note content reports an error instead of looping or clipping', () => {
  const notes = new Map([['f1', note('f1', [120])]]);
  assert.throws(() => planNotePages([block(0, 20, ['f1'])], notes, 100));
});

test('several long continuations can finish without overfilling a later page', () => {
  const notes = new Map(Array.from({ length: 4 }, (_, index) => [`f${index}`, note(`f${index}`, Array(9).fill(20))]));
  const pages = planNotePages([block(0, 20, [...notes.keys()])], notes, 100);
  assert.equal(pages[0].segments.length, 4);
  assert.equal(pages.flatMap(page => page.segments).reduce((sum, segment) => sum + segment.height, 0), 720);
  for (const page of pages) assert.ok(page.bodyHeight <= page.segments[0].top);
});

test('explicit footnotes display their number without changing the identifier', () => {
  assert.equal(noteLabel('F42'), '[42]');
  assert.equal(noteLabel('f7'), '[7]');
  assert.equal(noteLabel('f-name'), '[f-name]');
  assert.equal(noteLabel('e1'), '[e1]');
  assert.equal(noteLabel('\\f1'), '[f1]');
  assert.equal(noteKind('\\f1'), 'footnote');
  assert.equal(noteKind('\\e1'), 'endnote');
});

test('the first page includes the leading body offset and the body-to-note gap', () => {
  const notes = new Map([['f1', note('f1', [20])]]);
  const blocks = [block(12, 65), block(65, 79, ['f1'])];
  const pages = planNotePages(blocks, notes, 100, { gap: 8 });
  assert.equal(pages[0].end, 1);
  assert.equal(pages[1].segments[0].note.id, 'f1');
});
