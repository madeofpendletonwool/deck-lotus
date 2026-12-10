import test from 'node:test';
import assert from 'node:assert/strict';
import {
  pickCardPrice, pickSealedPrice, boosterExpectedValue, valueContents, openContents,
  sealedTotals, lotGain, parsePullList, productKind, needsPulls,
} from './sealed.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('card price prefers the finish, then tcgplayer over card kingdom, and skips euros', () => {
  const rows = [
    { provider: 'cardmarket', price_type: 'normal', price: 1 },
    { provider: 'cardkingdom', price_type: 'normal', price: 3 },
    { provider: 'tcgplayer', price_type: 'normal', price: 2 },
    { provider: 'cardkingdom', price_type: 'foil', price: 9 },
  ];
  assert.equal(pickCardPrice(rows, 'nonfoil'), 2);
  assert.equal(pickCardPrice(rows, 'foil'), 9);
  assert.equal(pickCardPrice(rows, 'etched'), 9);
  assert.equal(pickCardPrice([{ provider: 'cardmarket', price_type: 'normal', price: 5 }]), null);
  assert.equal(pickCardPrice([]), null);
});

test('sealed price takes retail, never the buylist', () => {
  assert.equal(pickSealedPrice([{ provider: 'cardkingdom', price_type: 'buylist', price: 150 }, { provider: 'cardkingdom', price_type: 'normal', price: 249.99 }]), 249.99);
  assert.equal(pickSealedPrice([{ provider: 'cardkingdom', price_type: 'buylist', price: 150 }]), null);
});

// Two configs: 3 in 4 packs have one rare, 1 in 4 swap the rare for a foil slot
const booster = {
  configs: [
    { weight: 3, sheets: { common: 2, rare: 1 } },
    { weight: 1, sheets: { common: 2, foil: 1 } },
  ],
  sheets: {
    common: { foil: false, total: 2, cards: [['c1', 1], ['c2', 1]] },
    rare: { foil: false, total: 4, cards: [['r1', 3], ['r2', 1]] },
    foil: { foil: true, total: 1, cards: [['r2', 1]] },
  },
};
const prices = { 'c1:n': 0.1, 'c2:n': 0.3, 'r1:n': 2, 'r2:n': 10, 'r2:f': 20 };
const priceOf = (uuid, foil) => prices[`${uuid}:${foil ? 'f' : 'n'}`] ?? null;

test('booster EV by hand: weights × picks × card chance × price', () => {
  const ev = boosterExpectedValue(booster, priceOf);
  // commons: 2 picks × (0.1+0.3)/2 = 0.4; rare: 0.75 × (3/4·2 + 1/4·10) = 3; foil: 0.25 × 20 = 5
  close(ev.ev, 0.4 + 3 + 5);
  close(ev.cardsPerPack, 3);
  assert.equal(ev.top[0].uuid, 'r2');
  assert.equal(ev.top[0].foil, true);
  close(ev.top[0].value, 5);
  close(ev.top[1].value, 0.75 * 0.25 * 10);
});

test('booster EV can ignore bulk below a floor', () => {
  const ev = boosterExpectedValue(booster, priceOf, { minPrice: 1 });
  close(ev.ev, 3 + 5);
});

test('unpriced cards count as nothing and are reported', () => {
  const ev = boosterExpectedValue(booster, (u, f) => (u === 'c1' ? null : priceOf(u, f)));
  close(ev.ev, 0.3 + 3 + 5);
  assert.equal(ev.unpriced, 1);
});

test('empty booster data is worth nothing rather than NaN', () => {
  assert.equal(boosterExpectedValue({ configs: [], sheets: {} }, priceOf).ev, 0);
});

const products = {
  pack: { pack: [{ set: 'dsk', code: 'play' }] },
  box: { sealed: [{ uuid: 'pack', name: 'Pack', count: 36 }] },
  precon: { deck: [{ set: 'fdc', name: 'Wretched Ranks' }], other: [{ name: 'Deck box' }] },
  lair: { card: [{ uuid: 'sl1', name: 'Bolt', foil: true }], deck: [{ set: 'slc', name: 'Drop' }] },
  intro: { variable: [{ configs: [
    { deck: [{ set: '10e', name: 'A' }], variable_config: [{ chance: 1, weight: 1 }] },
    { deck: [{ set: '10e', name: 'B' }], variable_config: [{ chance: 1, weight: 3 }] },
  ] }] },
};
const ctx = {
  cardPrice: (uuid, foil) => (uuid === 'sl1' && foil ? 4 : null),
  deckValue: (set, name) => ({ 'fdc|Wretched Ranks': 80, 'slc|Drop': 20, '10e|A': 10, '10e|B': 30 })[`${set}|${name}`] ?? null,
  boosterEv: (set, code) => (set === 'dsk' && code === 'play' ? 5 : null),
  productContents: (uuid) => products[uuid] || null,
};

test('contents value walks boxes into packs and marks it an estimate', () => {
  const v = valueContents(products.box, ctx);
  close(v.value, 36 * 5);
  assert.equal(v.estimated, true);
});

test('a precon is valued exactly by its decklist', () => {
  const v = valueContents(products.precon, ctx);
  assert.equal(v.value, 80);
  assert.equal(v.estimated, false);
  assert.equal(valueContents(products.lair, ctx).value, 24);
});

test('a random choice is averaged by weight', () => {
  const v = valueContents(products.intro, ctx);
  close(v.value, (10 * 1 + 30 * 3) / 4);
  assert.equal(v.estimated, true);
});

test('unknown parts are listed, not guessed', () => {
  const v = valueContents({ pack: [{ set: 'sld', code: 'bonus' }] }, ctx);
  assert.equal(v.value, 0);
  assert.deepEqual(v.unknown, ['SLD bonus booster']);
});

test('opening a box flattens to its packs; unpacking keeps them sealed', () => {
  const opened = openContents(products.box, { productContents: ctx.productContents });
  assert.deepEqual(opened.packs, [{ set: 'dsk', code: 'play', count: 36 }]);
  assert.equal(needsPulls(opened), true);
  const unpacked = openContents(products.box, { productContents: ctx.productContents, keepSealed: true });
  assert.deepEqual(unpacked.sealed.map((s) => [s.uuid, s.count]), [['pack', 36]]);
  assert.equal(unpacked.packs.length, 0);
});

test('opening a precon gives its deck and needs no pulls', () => {
  const opened = openContents(products.precon);
  assert.deepEqual(opened.decks, [{ set: 'fdc', name: 'Wretched Ranks', count: 1 }]);
  assert.deepEqual(opened.other, ['Deck box']);
  assert.equal(needsPulls(opened), false);
});

test('a variable product opens the chosen option', () => {
  const first = openContents(products.intro);
  assert.equal(first.decks[0].name, 'A');
  assert.deepEqual(first.variables[0].options, ['A', 'B']);
  assert.equal(openContents(products.intro, { choices: { 0: 1 } }).decks[0].name, 'B');
});

test('totals leave uncosted lots out of the gain', () => {
  const t = sealedTotals([
    { quantity: 2, purchase_price: 100, unit_value: 150 },
    { quantity: 1, purchase_price: null, unit_value: 50 },
    { quantity: 1, purchase_price: 40, unit_value: null },
  ]);
  assert.equal(t.items, 4);
  assert.equal(t.value, 350);
  assert.equal(t.cost, 240);
  assert.equal(t.gain, 300 - 240);
  close(t.gainPct, 60 / 240);
  assert.equal(t.uncosted, 1);
  assert.equal(t.unpriced, 1);
  assert.deepEqual(lotGain({ quantity: 2, purchase_price: 100, unit_value: 150 }), { gain: 100, pct: 0.5 });
  assert.equal(lotGain({ quantity: 1, purchase_price: null, unit_value: 5 }), null);
});

test('pull lists accept the usual export shapes', () => {
  assert.deepEqual(parsePullList('2 Lightning Bolt\n1x Sheoldred (DMU) 107 *F*\nIsland [dsk] 272 foil\n// comment\n\n'), [
    { quantity: 2, name: 'Lightning Bolt', set: null, number: null, foil: false },
    { quantity: 1, name: 'Sheoldred', set: 'DMU', number: '107', foil: true },
    { quantity: 1, name: 'Island', set: 'DSK', number: '272', foil: true },
  ]);
});

test('product kinds group categories the way collectors talk', () => {
  assert.equal(productKind({ category: 'deck', subtype: 'commander' }), 'commander');
  assert.equal(productKind({ category: 'box_set', subtype: 'secret_lair' }), 'secret_lair');
  assert.equal(productKind({ category: 'booster_box', subtype: 'play' }), 'booster_box');
  assert.equal(productKind({ category: 'booster_case', subtype: 'play' }), 'case');
  assert.equal(productKind({ category: 'limited_aid_tool' }), 'other');
});
