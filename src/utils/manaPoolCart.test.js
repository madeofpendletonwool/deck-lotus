import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCart, toConditionIds } from './manaPoolCart.js';

const cards = { 'Sol Ring': { uuid: 'sol', nonfoil: 1 }, 'Foil Only': { uuid: 'fo', nonfoil: 0 } };
const find = (name) => cards[name];

test('every line carries an id, not just a name', () => {
  const { cart, unmatched } = buildCart([{ name: 'Sol Ring', quantity: 2 }], find);
  assert.deepEqual(unmatched, []);
  assert.equal(cart[0].card_id, 'sol');
  assert.equal(cart[0].mtgjson_id, undefined);
  assert.equal(cart[0].quantity_requested, 2);
  assert.deepEqual(cart[0].finish_ids, ['NF']);
});

test('a chosen printing is pinned', () => {
  const { cart } = buildCart([{ name: 'Sol Ring', uuid: 'mine', foil: true }], find);
  assert.equal(cart[0].mtgjson_id, 'mine');
  assert.equal(cart[0].card_id, undefined);
  assert.deepEqual(cart[0].finish_ids, ['FO', 'EF']);
});

test('foil-only cards can be bought, unknown ones are reported and left out', () => {
  const { cart, unmatched } = buildCart([{ name: 'Foil Only' }, { name: 'Nope' }], find);
  assert.equal(cart.length, 1);
  assert.ok(cart[0].finish_ids.includes('FO'));
  assert.deepEqual(unmatched, ['Nope']);
});

test('conditions', () => {
  assert.deepEqual(toConditionIds('lp'), ['LP', 'MP', 'HP', 'DMG']);
  assert.equal(toConditionIds(null).length, 5);
});
