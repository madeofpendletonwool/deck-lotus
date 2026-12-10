import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseEntryQuery, searchCards, takenByOthers, mapToList } from './deckEntry.js';

const cards = ['Glimpse of Nature', 'Gaea\'s Cradle', 'Ornithopter', 'Ornithopter of Paradise', 'Natural Order', 'Sigarda\'s Aid', 'Aura Shards']
  .map((name) => ({ name }));

test('a count in front of the query', () => {
  assert.deepEqual(parseEntryQuery('3 orni'), { quantity: 3, query: 'orni' });
  assert.deepEqual(parseEntryQuery('12x orni'), { quantity: 12, query: 'orni' });
  assert.deepEqual(parseEntryQuery('orni'), { quantity: 1, query: 'orni' });
});

test('word prefixes find cards, best first', () => {
  assert.equal(searchCards(cards, 'glim nat')[0].name, 'Glimpse of Nature');
  assert.equal(searchCards(cards, 'orni')[0].name, 'Ornithopter');
  assert.equal(searchCards(cards, 'gaeas')[0].name, "Gaea's Cradle");
  assert.equal(searchCards(cards, 'nat')[0].name, 'Natural Order');
  assert.equal(searchCards(cards, 'shards')[0].name, 'Aura Shards');
  assert.equal(searchCards(cards, 'urashar')[0].name, 'Aura Shards');
  assert.deepEqual(searchCards(cards, ''), []);
});

test('singleton cards held elsewhere are taken; the key card and basics never are', () => {
  const event = {
    seats: [
      { id: 1, player: 'Ann', main: [['Aura Shards', 1], ['Ornithopter', 12], ['Plains', 7]], side: [] },
      { id: 2, player: 'Bo', main: [], side: [['Natural Order', 1]] },
      { id: 3, player: 'Cy', main: [], side: [] },
    ],
  };
  const cubeQty = new Map([['Aura Shards', 1], ['Ornithopter', 100], ['Natural Order', 1]]);
  const taken = takenByOthers(event, 3, cubeQty);
  assert.deepEqual(taken.get('Aura Shards'), ['Ann']);
  assert.deepEqual(taken.get('Natural Order'), ['Bo']);
  assert.ok(!taken.has('Ornithopter'));
  assert.ok(!taken.has('Plains'));
  assert.ok(!takenByOthers(event, 1, cubeQty).has('Aura Shards'));
});

test('map to list drops zeros and sorts', () => {
  assert.deepEqual(mapToList(new Map([['b', 2], ['a', 1], ['c', 0]])), [['a', 1], ['b', 2]]);
});
