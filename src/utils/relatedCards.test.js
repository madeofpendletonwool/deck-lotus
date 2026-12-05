import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isUuid, relatedRows, groupDeckTokens } from './relatedCards.js';

const GOBLIN = 'c2a8eed6-9133-56db-acbb-e5d14d3b94e6';
const GOBLIN_2 = '12a89d08-9938-5ef1-8c72-d8d57cff8cda';

test('isUuid spots MTGJSON uuids only', () => {
  assert.equal(isUuid(GOBLIN), true);
  assert.equal(isUuid('Goblin'), false);
  assert.equal(isUuid(null), false);
});

test('relatedRows turns token uuids into names and drops repeats', () => {
  const names = new Map([[GOBLIN, 'Goblin'], [GOBLIN_2, 'Goblin']]);
  const seen = new Set();
  const rows = relatedRows('Krenko, Mob Boss', { tokens: [GOBLIN, GOBLIN_2, GOBLIN] }, names, seen);
  assert.deepEqual(rows, [['Krenko, Mob Boss', 'Goblin', 'tokens']]);
  // Another printing of the same card adds nothing
  assert.deepEqual(relatedRows('Krenko, Mob Boss', { tokens: [GOBLIN] }, names, seen), []);
});

test('relatedRows keeps names, and drops uuids it cannot name', () => {
  const rows = relatedRows('Card', { spellbook: ['Shock', 'Shock'], tokens: ['00000000-0000-0000-0000-000000000000'], reverseRelated: 'odd' });
  assert.deepEqual(rows, [['Card', 'Shock', 'spellbook']]);
  assert.deepEqual(relatedRows('Card', null), []);
});

test('groupDeckTokens lists each token once with the cards that make it', () => {
  const out = groupDeckTokens([
    { token: 'Goblin', maker: 'Krenko, Mob Boss' },
    { token: 'Elemental', maker: 'Young Pyromancer' },
    { token: 'Goblin', maker: 'Goblin Instigator' },
    { token: 'Goblin', maker: 'Krenko, Mob Boss' },
    { token: GOBLIN, maker: 'Old import' },
  ]);
  assert.deepEqual(out, [
    { name: 'Elemental', makers: ['Young Pyromancer'] },
    { name: 'Goblin', makers: ['Goblin Instigator', 'Krenko, Mob Boss'] },
  ]);
});
