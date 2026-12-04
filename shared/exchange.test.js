import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSpares, parseKeep, priceForFinish, tradeTotals, giveWarnings, loanStatus,
  isMainSetNumber, completionSummary, completionPercent, pickMissing, matchWants,
} from './exchange.js';

test('spares are owned minus lent minus held by decks minus the keep buffer', () => {
  // 7 Lightning Bolts: 4 M10 (one lent), 2 foil 2XM, 1 LEA. Decks hold 3, keep 1.
  const r = computeSpares([
    { id: 'm10', quantity: 4, lent: 1, price: 1 },
    { id: '2xm-foil', quantity: 2, price: 5 },
    { id: 'lea', quantity: 1, price: 400 },
  ], { assigned: 3, keep: 1 });
  assert.equal(r.owned, 7);
  assert.equal(r.lent, 1);
  assert.equal(r.onHand, 6);
  assert.equal(r.spare, 2); // 6 − 3 − 1
  // The most valuable copies are the spare ones
  const byId = Object.fromEntries(r.copies.map((c) => [c.id, c.spare]));
  assert.deepEqual(byId, { lea: 1, '2xm-foil': 1, m10: 0 });
});

test('no spares when decks hold everything, and lent copies never count as spare', () => {
  assert.equal(computeSpares([{ quantity: 4 }], { assigned: 4 }).spare, 0);
  assert.equal(computeSpares([{ quantity: 4 }], { assigned: 5 }).spare, 0, 'over-assigned stays at zero');
  const r = computeSpares([{ id: 'a', quantity: 2, lent: 2, price: 100 }, { id: 'b', quantity: 1, price: 1 }]);
  assert.equal(r.spare, 1);
  assert.equal(r.copies.find((c) => c.id === 'a').spare, 0);
  assert.equal(r.copies.find((c) => c.id === 'b').spare, 1);
  // Lent more than owned (the collection shrank after lending) is clamped
  assert.equal(computeSpares([{ quantity: 1, lent: 3 }]).onHand, 0);
});

test('a playset keep buffer', () => {
  assert.equal(computeSpares([{ quantity: 9 }], { keep: 4 }).spare, 5);
  assert.equal(computeSpares([{ quantity: 3 }], { keep: 4 }).spare, 0);
});

test('unpriced copies are sold last', () => {
  const r = computeSpares([{ id: 'x', quantity: 1, price: null }, { id: 'y', quantity: 1, price: 0.1 }], { keep: 1 });
  assert.equal(r.copies.find((c) => c.id === 'y').spare, 1);
  assert.equal(r.copies.find((c) => c.id === 'x').spare, 0);
});

test('parseKeep', () => {
  assert.equal(parseKeep('4'), 4);
  assert.equal(parseKeep(-2), 0);
  assert.equal(parseKeep('x'), 0);
  assert.equal(parseKeep(2.7), 2);
  assert.equal(parseKeep(1000), 99);
});

test('prices by finish fall back and say so', () => {
  assert.deepEqual(priceForFinish({ normal: 1, foil: 3 }, 'foil'), { price: 3, estimated: false });
  assert.deepEqual(priceForFinish({ normal: 1 }, 'foil'), { price: 1, estimated: true });
  assert.deepEqual(priceForFinish({ foil: 2 }, 'etched'), { price: 2, estimated: false });
  assert.deepEqual(priceForFinish({ foil: 2 }, 'nonfoil'), { price: 2, estimated: true });
  assert.deepEqual(priceForFinish(null, 'nonfoil'), { price: null, estimated: false });
});

test('trade totals per side and provider, with the difference and percentage', () => {
  const t = tradeTotals([
    { side: 'give', quantity: 1, finish: 'nonfoil', prices: { tcgplayer: { normal: 100 }, cardkingdom: { normal: 110 } } },
    { side: 'give', quantity: 2, finish: 'foil', prices: { tcgplayer: { normal: 1, foil: 5 } } },
    { side: 'get', quantity: 4, finish: 'nonfoil', prices: { tcgplayer: { normal: 30 }, cardkingdom: { normal: 35 } } },
    { side: 'get', quantity: 1, finish: 'nonfoil', prices: {} },
  ], 'tcgplayer');
  assert.equal(t.give.byProvider.tcgplayer.total, 110);
  assert.equal(t.give.byProvider.cardkingdom.total, 110);
  assert.equal(t.give.byProvider.cardkingdom.unpriced, 2);
  assert.equal(t.get.byProvider.tcgplayer.total, 120);
  assert.equal(t.get.byProvider.tcgplayer.unpriced, 1);
  assert.equal(t.give.copies, 3);
  assert.equal(t.get.copies, 5);
  assert.equal(t.difference, 10);
  assert.equal(t.percent, 9.1);
});

test('an empty give side has no percentage', () => {
  const t = tradeTotals([{ side: 'get', quantity: 1, finish: 'nonfoil', prices: { tcgplayer: { normal: 2 } } }]);
  assert.equal(t.difference, 2);
  assert.equal(t.percent, null);
});

test('give warnings: decks that use the card and last copies', () => {
  const decks = [{ name: 'Atraxa', held: 1 }, { name: 'Krenko', held: 1 }, { name: 'Cube', held: 0 }];
  assert.deepEqual(giveWarnings({ name: 'Mana Crypt', owned: 2, giving: 1, decks }), ['Mana Crypt is used by 2 of your decks (Atraxa, Krenko)']);
  assert.deepEqual(giveWarnings({ name: 'Sol Ring', owned: 1, giving: 1 }), ['This is your last copy']);
  assert.deepEqual(giveWarnings({ name: 'Sol Ring', owned: 3, lent: 1, giving: 3 }), ['You only have 2 on hand (1 lent out)']);
  assert.deepEqual(giveWarnings({ name: 'Bolt', owned: 5, giving: 1 }), []);
});

test('loan status', () => {
  assert.equal(loanStatus({ due_at: '2026-12-01' }, '2026-12-03'), 'overdue');
  assert.equal(loanStatus({ due_at: '2026-12-03' }, '2026-12-03'), 'out', 'due today is not overdue yet');
  assert.equal(loanStatus({ due_at: null }, '2026-12-03'), 'out');
  assert.equal(loanStatus({ due_at: '2026-01-01', returned_at: '2026-01-02' }, '2026-12-03'), 'returned');
});

test('main set collector numbers', () => {
  assert.ok(isMainSetNumber('1', 281));
  assert.ok(isMainSetNumber('281', 281));
  assert.ok(!isMainSetNumber('282', 281), 'past the base size: showcase and friends');
  assert.ok(!isMainSetNumber('12a', 281));
  assert.ok(!isMainSetNumber('★1', 281));
  assert.ok(!isMainSetNumber('0', 281));
  assert.ok(isMainSetNumber('500', null), 'no base size known: any plain number');
});

test('completion summary with rarity breakdown and cost to complete', () => {
  const s = completionSummary([
    { rarity: 'common', owned: true },
    { rarity: 'common', owned: false, price: 0.1 },
    { rarity: 'rare', owned: false, price: 5, name: 'Big' },
    { rarity: 'rare', owned: true },
    { rarity: 'mythic', owned: false, price: null },
  ]);
  assert.equal(s.total, 5);
  assert.equal(s.owned, 2);
  assert.equal(s.percent, 40);
  assert.deepEqual(s.byRarity, { common: { total: 2, owned: 1 }, rare: { total: 2, owned: 1 }, mythic: { total: 1, owned: 0 } });
  assert.equal(s.costToComplete, 5.1);
  assert.equal(s.unpriced, 1);
  assert.equal(s.mostValuableMissing.name, 'Big');
  assert.equal(s.missing, 3);
});

test('completion percent never rounds up to 100 while something is missing', () => {
  assert.equal(completionPercent(999, 1000), 99.9);
  assert.equal(completionPercent(9999, 10000), 99.9);
  assert.equal(completionPercent(1, 3), 33.3);
  assert.equal(completionPercent(3, 3), 100);
  assert.equal(completionPercent(0, 0), 0);
});

test('picking missing cards for the shopping list', () => {
  const slots = [
    { id: 1, rarity: 'rare', owned: false, price: 3 },
    { id: 2, rarity: 'rare', owned: false, price: 12 },
    { id: 3, rarity: 'common', owned: false, price: 0.1 },
    { id: 4, rarity: 'rare', owned: true, price: 1 },
    { id: 5, rarity: 'mythic', owned: false, price: null },
  ];
  assert.deepEqual(pickMissing(slots).map((s) => s.id), [1, 2, 3, 5]);
  assert.deepEqual(pickMissing(slots, { rarities: ['rare'] }).map((s) => s.id), [1, 2]);
  assert.deepEqual(pickMissing(slots, { rarities: ['rare', 'mythic'], maxPrice: 5 }).map((s) => s.id), [1]);
});

test('matching wants against spares', () => {
  const wants = new Map([[1, 2], [2, 1]]);
  const m = matchWants(wants, [
    { user: 'jake', card_id: 1, spare: 1 },
    { user: 'amy', card_id: 1, spare: 3 },
    { user: 'amy', card_id: 3, spare: 9 },
    { user: 'bob', card_id: 2, spare: 0 },
  ]);
  assert.equal(m.length, 1);
  assert.equal(m[0].card_id, 1);
  assert.equal(m[0].available, 4);
  assert.deepEqual(m[0].offers.map((o) => o.user), ['amy', 'jake']);
});
