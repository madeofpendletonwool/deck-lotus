/**
 * The dry-run numbers on the import preview: what committing would do with the current choices.
 * Pure, so it is unit tested. Mirrors commitImport in src/services/collectionImportService.js.
 *
 * summary: the job summary ({ matched, ambiguous, copiesByStatus }); current: { copies } now;
 * excluded: Map line -> { quantity, status } of rows the user unticked;
 * picked: Map line -> quantity of ambiguous rows the user chose a printing for (these go in
 * even when ambiguous rows are otherwise left out).
 */
export function dryRun({ summary, current, mode = 'merge', includeAmbiguous = true, excluded = new Map(), picked = new Map() }) {
  const by = summary?.copiesByStatus || {};
  let rows = summary?.matched || 0;
  let copies = by.matched || 0;
  if (includeAmbiguous) {
    rows += summary?.ambiguous || 0;
    copies += by.ambiguous || 0;
  } else {
    for (const [line, quantity] of picked) {
      if (excluded.has(line)) continue;
      rows += 1;
      copies += quantity;
    }
  }
  for (const row of excluded.values()) {
    if (row.status === 'matched' || (row.status === 'ambiguous' && includeAmbiguous)) {
      rows -= 1;
      copies -= row.quantity;
    }
  }
  const before = current?.copies || 0;
  rows = Math.max(rows, 0);
  copies = Math.max(copies, 0);
  return { rows, copies, before, after: mode === 'replace' ? copies : before + copies, removed: mode === 'replace' ? before : 0 };
}
