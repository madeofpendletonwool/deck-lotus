import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCopySettings, anyCopyFeature, parseCondition, parseLanguage, parseMoney, parseDate,
  mergedPrice, pickRemovals, copyValue, assignStacks, suggestHome, sortPullLines, groupByLocation,
  costSummary, positions, spendingBy, monthOf, DEFAULT_COPY_SETTINGS,
} from './copies.js';

test('settings default to everything off', () => {
  const s = normalizeCopySettings(undefined);
  assert.equal(anyCopyFeature(s), false);
  assert.deepEqual(s, { ...DEFAULT_COPY_SETTINGS, conditionMultipliers: { ...DEFAULT_COPY_SETTINGS.conditionMultipliers } });
});

test('settings keep valid values and clamp the rest', () => {
  const s = normalizeCopySettings({ trackLocations: true, trackCondition: 'yes', conditionMultipliers: { LP: 0.9, MP: 7, HP: 'x', NM: 0.5 }, bulkThreshold: -3 });
  assert.equal(s.trackLocations, true);
  assert.equal(s.trackCondition, false, 'only a real true turns a feature on');
  assert.equal(s.conditionMultipliers.LP, 0.9);
  assert.equal(s.conditionMultipliers.MP, 1);
  assert.equal(s.conditionMultipliers.HP, 0.5, 'nonsense keeps the default');
  assert.equal(s.conditionMultipliers.NM, 1, 'near mint is always full price');
  assert.equal(s.bulkThreshold, 0);
  assert.equal(anyCopyFeature(s), true);
});

test('conditions read store wording', () => {
  assert.equal(parseCondition('Near Mint'), 'NM');
  assert.equal(parseCondition('mint'), 'NM');
  assert.equal(parseCondition('SP'), 'LP');
  assert.equal(parseCondition('Lightly Played'), 'LP');
  assert.equal(parseCondition('played'), 'MP');
  assert.equal(parseCondition('HP'), 'HP');
  assert.equal(parseCondition('Damaged'), 'DMG');
  assert.equal(parseCondition('graded 10'), null);
  assert.equal(parseCondition(''), null);
});

test('languages read codes and names', () => {
  assert.equal(parseLanguage('ja'), 'ja');
  assert.equal(parseLanguage('Japanese'), 'ja');
  assert.equal(parseLanguage('Portuguese (Brazil)'), 'pt');
  assert.equal(parseLanguage('Chinese Traditional'), 'zht');
  assert.equal(parseLanguage('EN'), 'en');
  assert.equal(parseLanguage('Klingon'), null);
});

test('money and dates', () => {
  assert.equal(parseMoney('$1.50'), 1.5);
  assert.equal(parseMoney('1,50'), 1.5);
  assert.equal(parseMoney('1,250.00'), 1250);
  assert.equal(parseMoney(''), null);
  assert.equal(parseMoney('-2'), null);
  assert.equal(parseMoney('abc'), null);
  assert.equal(parseMoney(3.456), 3.46);
  assert.equal(parseDate('2026-11-03'), '2026-11-03');
  assert.equal(parseDate('2026-11-03 10:00:00'), '2026-11-03');
  assert.equal(parseDate('11/03/2026'), null);
});

test('merged price averages the copies that have a price', () => {
  assert.equal(mergedPrice(2, 1, 2, 3), 2);
  assert.equal(mergedPrice(3, 1, 1, null), 1, 'unpriced copies take the average');
  assert.equal(mergedPrice(1, null, 1, null), null);
  assert.equal(mergedPrice(0, null, 2, 5), 5);
});

test('removals come from the default stack, then unsorted copies, then the newest stacks', () => {
  const stacks = [
    { id: 1, quantity: 2, condition: 'NM', language: 'en', location_id: 7 },
    { id: 2, quantity: 1, condition: 'LP', language: 'en', location_id: null },
    { id: 3, quantity: 2, condition: 'NM', language: 'en', location_id: null },
    { id: 4, quantity: 1, condition: 'NM', language: 'en', location_id: 8 },
  ];
  assert.deepEqual(pickRemovals(stacks, 1), [{ id: 3, take: 1 }]);
  assert.deepEqual(pickRemovals(stacks, 4), [{ id: 3, take: 2 }, { id: 2, take: 1 }, { id: 4, take: 1 }]);
  assert.deepEqual(pickRemovals(stacks, 99).reduce((n, r) => n + r.take, 0), 6);
  assert.deepEqual(pickRemovals(stacks, 0), []);
});

test('condition-aware value only applies when conditions are tracked', () => {
  const on = normalizeCopySettings({ trackCondition: true });
  assert.equal(copyValue(10, 'LP', on), 8.5);
  assert.equal(copyValue(10, 'DMG', on), 3);
  assert.equal(copyValue(10, 'LP', normalizeCopySettings({})), 10);
  assert.equal(copyValue(null, 'LP', on), null);
});

test('a deck box feeds its own deck first, then binders, then other deck boxes', () => {
  const rows = [
    { id: 10, deck_id: 1, printing_id: 100, owned_quantity: 2 }, // older deck
    { id: 20, deck_id: 2, printing_id: 101, owned_quantity: 2 },
  ];
  const stacks = [
    { id: 1, printing_id: 100, finish: 'nonfoil', quantity: 1, location_id: 5, location_order: 0 }, // binder
    { id: 2, printing_id: 101, finish: 'nonfoil', quantity: 2, location_id: 9, location_order: 2 }, // deck 2's box
    { id: 3, printing_id: 100, finish: 'foil', quantity: 1, location_id: 5, location_order: 0 },
  ];
  const out = assignStacks(rows, stacks, new Map([[9, 2]]));
  assert.deepEqual(out.get(20), [{ stack_id: 2, quantity: 2 }], "deck 2 gets its own box even though it's newer");
  assert.deepEqual(out.get(10), [{ stack_id: 1, quantity: 1 }, { stack_id: 3, quantity: 1 }], 'nonfoil before foil');
});

test('another deck box is the last resort', () => {
  const rows = [{ id: 10, deck_id: 1, printing_id: 100, owned_quantity: 3 }];
  const stacks = [
    { id: 1, printing_id: 100, finish: 'nonfoil', quantity: 1, location_id: 9 },
    { id: 2, printing_id: 200, finish: 'nonfoil', quantity: 1, location_id: null },
    { id: 3, printing_id: 100, finish: 'nonfoil', quantity: 1, location_id: null },
  ];
  const out = assignStacks(rows, stacks, new Map([[9, 2]]));
  assert.deepEqual(out.get(10), [{ stack_id: 3, quantity: 1 }, { stack_id: 2, quantity: 1 }, { stack_id: 1, quantity: 1 }]);
});

test('rows never take more than the stacks have', () => {
  const rows = [{ id: 1, deck_id: 1, printing_id: 1, owned_quantity: 5 }, { id: 2, deck_id: 2, printing_id: 1, owned_quantity: 5 }];
  const stacks = [{ id: 1, printing_id: 1, finish: 'nonfoil', quantity: 3, location_id: null }];
  const out = assignStacks(rows, stacks);
  assert.equal(out.get(1)[0].quantity, 3);
  assert.deepEqual(out.get(2), []);
});

test('suggested home: same printing, then card, then set', () => {
  const homes = {
    byPrinting: new Map([[100, new Map([[5, 1], [6, 3]])]]),
    byCard: new Map([[7, new Map([[8, 2]])]]),
    bySet: new Map([['m11', new Map([[9, 40], [4, 40]])]]),
  };
  assert.equal(suggestHome({ printing_id: 100, card_id: 7, set_code: 'm11' }, homes), 6);
  assert.equal(suggestHome({ printing_id: 101, card_id: 7, set_code: 'm11' }, homes), 8);
  assert.equal(suggestHome({ printing_id: 101, card_id: 1, set_code: 'm11' }, homes), 4, 'ties go to the lower id');
  assert.equal(suggestHome({ printing_id: 101, card_id: 1, set_code: 'xyz' }, homes), null);
});

test('pull lines walk locations in order, then set and collector number', () => {
  const lines = [
    { name: 'B', set_code: 'm11', collector_number: '10', location_id: 2, location_order: 1 },
    { name: 'A', set_code: 'm11', collector_number: '9', location_id: 2, location_order: 1 },
    { name: 'C', set_code: 'abc', collector_number: '1', location_id: null },
    { name: 'D', set_code: 'zzz', collector_number: '1', location_id: 1, location_order: 0 },
  ];
  assert.deepEqual(sortPullLines(lines).map((l) => l.name), ['D', 'A', 'B', 'C']);
  assert.deepEqual(groupByLocation(lines).map((g) => [g.location_id, g.lines.length]), [[1, 1], [2, 2], [null, 1]]);
});

test('cost summary counts only copies with a purchase price', () => {
  const s = costSummary([
    { quantity: 2, purchase_price: 1, value_each: 3 },
    { quantity: 1, purchase_price: 10, value_each: 4 },
    { quantity: 5, purchase_price: null, value_each: 100 },
  ]);
  assert.deepEqual(s, { cost: 12, value: 10, gain: -2, gainPct: -16.7, pricedCopies: 3, unpricedCopies: 5 });
  assert.equal(costSummary([]).gainPct, null);
});

test('best and worst positions', () => {
  const { best, worst } = positions([
    { id: 1, quantity: 2, purchase_price: 1, value_each: 3 },
    { id: 2, quantity: 1, purchase_price: 10, value_each: 4 },
    { id: 3, quantity: 1, purchase_price: 5, value_each: 5 },
    { id: 4, quantity: 1, purchase_price: null, value_each: 50 },
  ]);
  assert.deepEqual(best.map((p) => [p.id, p.gain]), [[1, 4]]);
  assert.deepEqual(worst.map((p) => [p.id, p.gain, p.gainPct]), [[2, -6, -60]]);
});

test('spending by month uses the acquired date, else the date added', () => {
  const rows = [
    { quantity: 2, purchase_price: 1.5, acquired_at: '2026-10-05', created_at: '2026-12-01 10:00:00' },
    { quantity: 1, purchase_price: 4, acquired_at: null, created_at: '2026-12-01 10:00:00' },
    { quantity: 1, purchase_price: 2, acquired_at: '2026-12-20' },
    { quantity: 9, purchase_price: null, acquired_at: '2026-12-20' },
  ];
  assert.deepEqual(spendingBy(rows, monthOf), [
    { key: '2026-10', spent: 3, copies: 2 },
    { key: '2026-12', spent: 6, copies: 2 },
  ]);
});
