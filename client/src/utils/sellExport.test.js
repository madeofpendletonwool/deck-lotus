import { test } from 'node:test';
import assert from 'node:assert/strict';
import { csvField, tcgplayerCsv, cardKingdomCsv, plainText, spareItems, filterSpares, TCGPLAYER_HEADER } from './sellExport.js';

const items = [
  { name: 'Lightning Bolt', set_code: 'M10', set_name: 'Magic 2010', collector_number: '146', rarity: 'common', finish: 'nonfoil', quantity: 3, price: 1.5, tcgplayer_product_id: 33000 },
  { name: 'Lightning Bolt', set_code: 'M10', set_name: 'Magic 2010', collector_number: '146', rarity: 'common', finish: 'foil', quantity: 1, price: 12, tcgplayer_product_id: 33000 },
  { name: 'Fire // Ice', set_code: 'MH2', set_name: 'Modern Horizons 2, "special"', collector_number: '290', rarity: 'uncommon', finish: 'etched', quantity: 1, price: null },
];

test('CSV fields are quoted only when needed', () => {
  assert.equal(csvField('plain'), 'plain');
  assert.equal(csvField('a,b'), '"a,b"');
  assert.equal(csvField('say "hi"'), '"say ""hi"""');
  assert.equal(csvField(null), '');
});

test('TCGplayer CSV uses the seller pricing layout', () => {
  const lines = tcgplayerCsv(items).trim().split('\n');
  assert.equal(lines[0], TCGPLAYER_HEADER.join(','));
  assert.equal(lines.length, 4);
  assert.equal(lines[1], '33000,Magic,Magic 2010,Lightning Bolt,,146,C,Near Mint,1.50,,,,,3,1.50,');
  assert.ok(lines[2].includes('Near Mint Foil'));
  assert.ok(lines[3].startsWith(',Magic,"Modern Horizons 2, ""special""",Fire // Ice'));
});

test('Card Kingdom CSV: Title, Edition, Foil, Quantity, merging duplicate lines', () => {
  const twice = [...items, { ...items[0], collector_number: '146b', quantity: 2 }];
  const lines = cardKingdomCsv(twice).trim().split('\n');
  assert.deepEqual(lines, [
    'Title,Edition,Foil,Quantity',
    'Lightning Bolt,Magic 2010,0,5',
    'Lightning Bolt,Magic 2010,1,1',
    'Fire // Ice,"Modern Horizons 2, ""special""",1,1',
  ]);
});

test('plain text marks foils and etched copies', () => {
  assert.equal(plainText(items), '3 Lightning Bolt (M10) 146\n1 Lightning Bolt (M10) 146 *F*\n1 Fire // Ice (MH2) 290 *E*\n');
  assert.equal(plainText([]), '');
});

const cards = [
  { card_id: 1, name: 'Mana Crypt', staple: true, copies: [{ set_code: 'EMA', price: 150, spare: 1, finish: 'nonfoil' }] },
  { card_id: 2, name: 'Bolt', staple: true, copies: [{ set_code: 'M10', price: 1.5, spare: 6, finish: 'nonfoil' }, { set_code: '2XM', price: 3, spare: 1, finish: 'foil' }] },
  { card_id: 3, name: 'Grizzly Bears', staple: false, copies: [{ set_code: 'M10', price: 0.1, spare: 9, finish: 'nonfoil' }] },
];

test('spare items: one per printing and finish with the spare count', () => {
  const out = spareItems(cards);
  assert.equal(out.length, 4);
  assert.deepEqual(out.map((i) => i.quantity), [1, 6, 1, 9]);
});

test('filtering and sorting the sell list', () => {
  assert.deepEqual(filterSpares(cards).map((c) => c.name), ['Mana Crypt', 'Bolt', 'Grizzly Bears']);
  assert.deepEqual(filterSpares(cards, { minPrice: 2 }).map((c) => [c.name, c.spare]), [['Mana Crypt', 1], ['Bolt', 1]]);
  assert.deepEqual(filterSpares(cards, { staple: 'hide' }).map((c) => c.name), ['Grizzly Bears']);
  assert.deepEqual(filterSpares(cards, { set: 'M10', sort: 'spare' }).map((c) => c.name), ['Grizzly Bears', 'Bolt']);
  assert.deepEqual(filterSpares(cards, { sort: 'name' }).map((c) => c.name), ['Bolt', 'Grizzly Bears', 'Mana Crypt']);
  assert.equal(filterSpares(cards, { query: 'bol' })[0].value, 12);
});
