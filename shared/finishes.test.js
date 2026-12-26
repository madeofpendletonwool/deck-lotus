import { test } from 'node:test';
import assert from 'node:assert/strict';
import { finishesOf, foilCopies, exactCaps } from './finishes.js';

const row = (id, version, quantity, foil = 0, owned = 0) => ({ id, version, quantity, foil_quantity: foil, owned_quantity: owned });
const own = (o) => new Map(Object.entries(o).map(([v, [nonfoil, foil]]) => [v, { nonfoil, foil }]));

test('one-finish printings decide for themselves', () => {
  assert.deepEqual(finishesOf('foil, nonfoil'), { foil: true, nonfoil: true, etchedOnly: false });
  assert.equal(foilCopies({ quantity: 2, foil_quantity: 0, finishes: 'foil' }), 2);
  assert.equal(foilCopies({ quantity: 2, foil_quantity: 0, finishes: 'etched' }), 2);
  assert.equal(foilCopies({ quantity: 2, foil_quantity: 2, finishes: 'nonfoil' }), 0);
  assert.equal(foilCopies({ quantity: 2, foil_quantity: 1, finishes: null }), 1);
});

test('another printing or finish does not fill an exact row', () => {
  assert.equal(exactCaps([row(1, 'A', 1)], own({ B: [4, 4] })).get(1), 0);
  assert.equal(exactCaps([row(1, 'A', 1, 1)], own({ A: [4, 0] })).get(1), 0);
  assert.equal(exactCaps([row(1, 'A', 1, 1)], own({ A: [0, 1] })).get(1), 1);
  assert.equal(exactCaps([row(1, 'A', 4, 1)], own({ A: [2, 3] })).get(1), 3);
});

test('two rows cannot hold the same copy; the older deck keeps it', () => {
  const caps = exactCaps([row(1, 'A', 1, 0, 1), row(2, 'A', 1, 0, 1)], own({ A: [1, 0] }));
  assert.equal(caps.get(1), 1);
  assert.equal(caps.get(2), 0);
});

test('a row asking for more gets only what the others do not hold', () => {
  const rows = [row(1, 'A', 2), row(2, 'A', 2, 0, 1)];
  assert.equal(exactCaps(rows, own({ A: [2, 0] }), { last: 1 }).get(1), 1);
});
