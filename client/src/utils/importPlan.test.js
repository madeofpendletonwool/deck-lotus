import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dryRun } from './importPlan.js';

const summary = { matched: 10, ambiguous: 4, unmatched: 2, copiesByStatus: { matched: 25, ambiguous: 6, unmatched: 3 } };

test('merge adds matched and ambiguous copies to what you have', () => {
  assert.deepEqual(dryRun({ summary, current: { copies: 100 } }), { rows: 14, copies: 31, before: 100, after: 131, removed: 0 });
});

test('replace swaps the collection out', () => {
  assert.deepEqual(dryRun({ summary, current: { copies: 100 }, mode: 'replace' }), { rows: 14, copies: 31, before: 100, after: 31, removed: 100 });
});

test('excluded rows come off; leaving ambiguous out keeps only picked ones', () => {
  const excluded = new Map([[3, { quantity: 4, status: 'matched' }], [7, { quantity: 2, status: 'ambiguous' }], [9, { quantity: 1, status: 'unmatched' }]]);
  assert.equal(dryRun({ summary, current: { copies: 0 }, excluded }).copies, 25);
  const picked = new Map([[7, 2], [8, 1]]);
  const r = dryRun({ summary, current: { copies: 0 }, includeAmbiguous: false, excluded, picked });
  assert.deepEqual([r.rows, r.copies], [10, 22]); // 25 matched - 4 excluded + 1 picked (line 7 is excluded)
});
