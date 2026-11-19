export const tablePageBreakAttribute = 'data-table-page-break-before';

// Each interval ends at a boundary that no merged cell crosses.
export function tableRowGroups(rows) {
  const groups = [];
  let from = 0;
  let through = 0;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    const remaining = row.parentElement.rows.length - row.sectionRowIndex;
    for (const cell of row.cells) {
      const span = Math.min(remaining, cell.rowSpan || remaining);
      through = Math.max(through, index + span);
    }
    if (index + 1 >= through) {
      groups.push({
        from, to: index + 1,
        pageBreakBefore: from > 0 && rows[from].getAttribute(tablePageBreakAttribute) === 'true',
      });
      from = index + 1;
    }
  }
  return groups;
}
