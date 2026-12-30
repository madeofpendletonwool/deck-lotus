import { test } from 'node:test';
import assert from 'node:assert/strict';
import { matchRow, normalizeName, stackDetailsOf, groupForWrite } from './collectionMatch.js';

// A tiny card index: Sol Ring (two sets, two printings in CMR), Delver (DFC), Fire // Ice and a card called Fire
function makeIndex() {
  const p = (id, cardId, set, cn) => ({ id, cardId, set, cn });
  const printings = [
    p(1, 10, 'CMR', '472'), p(2, 10, 'CMR', '650'), p(3, 10, 'C21', '263'),
    p(4, 20, 'ISD', '51'),
    p(5, 30, 'APC', '128'),
    p(6, 40, 'TST', '1'),
    p(7, 50, 'M10', '146'),
  ];
  const byCard = new Map();
  const bySetNumber = new Map();
  for (const x of printings) {
    if (!byCard.has(x.cardId)) byCard.set(x.cardId, []);
    byCard.get(x.cardId).push(x);
    const k = `${x.set}|${x.cn}`;
    if (!bySetNumber.has(k)) bySetNumber.set(k, []);
    bySetNumber.get(k).push(x);
  }
  return {
    byName: new Map([
      ['sol ring', 10], ['delver of secrets // insectile aberration', 20], ['delver of secrets', 20], ['insectile aberration', 20],
      ['fire // ice', 30], ['fire', 40], ['ice', 30], ['lightning bolt', 50],
    ]),
    byCard,
    bySetNumber,
    byScryfall: new Map([['aaaaaaaa-0000-0000-0000-000000000001', printings[2]]]),
    setCodes: new Set(['CMR', 'C21', 'ISD', 'APC', 'TST', 'M10']),
    setByName: new Map([['commander legends', 'CMR'], ['innistrad', 'ISD'], ['magic 2010', 'M10']]),
    setNames: new Map([['CMR', 'Commander Legends'], ['C21', 'Commander 2021']]),
    orderPrintings: (cardId) => [...byCard.get(cardId)].reverse(),
  };
}

test('Scryfall id wins over everything else', () => {
  const r = matchRow({ name: 'Wrong Name', setCode: 'CMR', collectorNumber: '472', scryfallId: 'aaaaaaaa-0000-0000-0000-000000000001' }, makeIndex());
  assert.deepEqual([r.status, r.printingId, r.via], ['matched', 3, 'scryfall']);
});

test('name + set + collector number is an exact match, leading zeros ignored', () => {
  const idx = makeIndex();
  assert.equal(matchRow({ name: 'Sol Ring', setCode: 'CMR', collectorNumber: '650' }, idx).printingId, 2);
  assert.equal(matchRow({ name: 'Lightning Bolt', setCode: 'M10', collectorNumber: '0146' }, idx).printingId, 7);
});

test('a set given by name resolves to its code', () => {
  const r = matchRow({ name: 'Lightning Bolt', setName: 'Magic 2010' }, makeIndex());
  assert.deepEqual([r.status, r.printingId], ['matched', 7]);
});

test('several printings in the set and no number is ambiguous within the set', () => {
  const r = matchRow({ name: 'Sol Ring', setCode: 'CMR' }, makeIndex());
  assert.equal(r.status, 'ambiguous');
  assert.deepEqual(r.candidates.map((c) => c.id), [1, 2]);
  assert.equal(r.candidates[0].set_name, 'Commander Legends');
});

test('a double-faced card matches by either face, and " / " reads as " // "', () => {
  const idx = makeIndex();
  assert.equal(matchRow({ name: 'Delver of Secrets', setCode: 'ISD', collectorNumber: '51' }, idx).printingId, 4);
  assert.equal(matchRow({ name: 'Delver of Secrets / Insectile Aberration' }, idx).printingId, 4);
});

test('a card named like a face of a split card keeps its own name', () => {
  assert.equal(matchRow({ name: 'Fire' }, makeIndex()).printingId, 6);
});

test('decorated names fall back to the plain name', () => {
  assert.equal(matchRow({ name: 'Lightning Bolt (Showcase)', setCode: 'M10' }, makeIndex()).printingId, 7);
});

test('an unknown set is ambiguous over every printing, default first', () => {
  const r = matchRow({ name: 'Sol Ring', setCode: 'XLST', collectorNumber: 'C16-177' }, makeIndex());
  assert.equal(r.status, 'ambiguous');
  assert.equal(r.printingId, 3); // orderPrintings puts C21 first in this index
  assert.match(r.note, /Unknown set XLST/);
});

test('a foreign name matches by set and number when only one card is there', () => {
  const r = matchRow({ name: 'Blitzschlag', setCode: 'M10', collectorNumber: '146' }, makeIndex());
  assert.deepEqual([r.status, r.printingId], ['matched', 7]);
  assert.match(r.note, /name differs/);
});

test('nothing found is unmatched', () => {
  assert.equal(matchRow({ name: 'Not A Card' }, makeIndex()).status, 'unmatched');
});

test('names are normalized', () => {
  assert.equal(normalizeName('  Urza’s  Saga '), "urza's saga");
  assert.equal(normalizeName('Fire / Ice'), 'fire // ice');
});

test('import rows map onto copy-detail stacks, defaulting to near mint English', () => {
  assert.deepEqual(stackDetailsOf({}), { condition: 'NM', language: 'en', purchaseCurrency: null, purchasePrice: null, location: null });
  assert.deepEqual(stackDetailsOf({ condition: 'lp', language: 'ja', purchasePrice: 1.234, currency: 'EUR', location: ' Binder 2 ' }),
    { condition: 'LP', language: 'ja', purchaseCurrency: 'EUR', purchasePrice: 1.23, location: 'Binder 2' });
  assert.equal(stackDetailsOf({ condition: 'dm' }).condition, 'DMG');
  assert.equal(stackDetailsOf({ language: 'klingon' }).language, 'en');
});

test('rows on the same printing, finish and details are summed', () => {
  const rows = [
    { printingId: 1, cardId: 10, finish: 'nonfoil', quantity: 2, condition: 'nm' },
    { printingId: 1, cardId: 10, finish: 'nonfoil', quantity: 1 },
    { printingId: 1, cardId: 10, finish: 'nonfoil', quantity: 1, condition: 'lp' },
    { printingId: 1, cardId: 10, finish: 'foil', quantity: 1, condition: 'nm' },
    { printingId: 1, cardId: 10, finish: 'nonfoil', quantity: 1, condition: 'nm', location: 'Box A' },
    { printingId: 1, cardId: 10, finish: 'nonfoil', quantity: 2, condition: 'nm', location: 'box a' },
  ];
  assert.deepEqual(groupForWrite(rows).map((g) => [g.finish, g.quantity, g.condition, g.location]), [
    ['nonfoil', 3, 'NM', null], ['nonfoil', 1, 'LP', null], ['foil', 1, 'NM', null], ['nonfoil', 3, 'NM', 'Box A'],
  ]);
});

// TCGplayer's names for sets MTGJSON files elsewhere
function indexWithPromos() {
  const idx = makeIndex();
  const add = (id, cardId, set, cn) => {
    const x = { id, cardId, set, cn };
    idx.byCard.get(cardId).push(x);
    idx.bySetNumber.set(`${set}|${cn}`, [x]);
    idx.setCodes.add(set);
  };
  add(8, 10, 'PLST', 'C16-177');
  add(9, 50, 'PBLB', '38p');
  return idx;
}

test('TCGplayer LIST / "The List Reprints" is MTGJSON PLST with the same numbers', () => {
  const idx = indexWithPromos();
  assert.deepEqual(matchRow({ name: 'Sol Ring', setCode: 'LIST', collectorNumber: 'C16-177' }, idx).printingId, 8);
  const byName = matchRow({ name: 'Sol Ring', setName: 'The List Reprints', collectorNumber: 'C16-177' }, idx);
  assert.deepEqual([byName.status, byName.printingId], ['matched', 8]);
});

test('a Promo Pack code PP<set> #38 is MTGJSON P<set> #38p', () => {
  const r = matchRow({ name: 'Lightning Bolt', setCode: 'PPBLB', collectorNumber: '38' }, indexWithPromos());
  assert.deepEqual([r.status, r.printingId], ['matched', 9]);
});
