import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceOf, listHeadline, buildable } from './intel.js';
import { collectionReport } from '../../shared/collection.js';

test('sourceOf: free copies first, then other decks, then buying', () => {
  assert.equal(sourceOf({ owned: 2, free: 1 }), 'free');
  assert.equal(sourceOf({ owned: 2, free: 0 }), 'decks');
  assert.equal(sourceOf({ owned: 0, free: 0 }), 'buy');
});

const rows = [
  { card_id: 1, name: 'Sol Ring', quantity: 1, board_type: 'mainboard' },
  { card_id: 2, name: 'Rhystic Study', quantity: 1, board_type: 'mainboard' },
  { card_id: 3, name: 'Thassa\'s Oracle', quantity: 1, board_type: 'mainboard' },
  { card_id: 4, name: 'Island', type_line: 'Basic Land — Island', quantity: 30, board_type: 'mainboard' },
  { card_id: 5, name: 'Relentless Rats', quantity: 3, board_type: 'mainboard' },
];

test('listHeadline splits a list into free, from other decks and to buy', () => {
  const report = collectionReport({
    rows,
    owned: new Map([[1, 2], [2, 1], [5, 1]]),
    // Rhystic Study's only copy is in another deck; one Sol Ring is too
    otherDecks: [
      { deck_id: 9, deck_name: 'Other', card_id: 2, quantity: 1, held: 1 },
      { deck_id: 9, deck_name: 'Other', card_id: 1, quantity: 1, held: 1 },
    ],
    cheapest: new Map([[3, 20], [5, 0.5]]),
    ownDeck: false,
  });
  const h = listHeadline(report);
  assert.equal(h.copies, 6, 'basics are left out');
  assert.equal(h.basics, 30);
  assert.equal(h.free, 2, 'one free Sol Ring, one free Rat');
  assert.equal(h.fromDecks, 1, 'Rhystic Study');
  assert.equal(h.owned, 3);
  assert.equal(h.missing, 3, 'the Oracle and two Rats');
  assert.equal(h.cost, 21);
});

test('buildable counts copies already in your deck as ready', () => {
  const own = collectionReport({
    rows: [
      { card_id: 1, name: 'Sol Ring', quantity: 1, owned_quantity: 1, board_type: 'mainboard' },
      { card_id: 2, name: 'Rhystic Study', quantity: 1, owned_quantity: 0, board_type: 'mainboard' },
      { card_id: 3, name: 'Arcane Signet', quantity: 1, owned_quantity: 0, board_type: 'mainboard' },
    ],
    owned: new Map([[1, 1], [2, 1]]),
    otherDecks: [],
    cheapest: new Map([[3, 1.5]]),
    ownDeck: true,
  });
  const b = buildable(own, true);
  assert.deepEqual(b, { copies: 3, ready: 2, missing: 1, pct: 66.7, cost: 1.5 });
});
