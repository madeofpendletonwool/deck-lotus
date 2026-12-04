import test from 'node:test';
import assert from 'node:assert/strict';
import { toItems, filterItems, groupByLocation, costTotals, activeFilterCount, EMPTY_FILTERS } from './inventory.js';
import { normalizeCopySettings } from '../../../shared/copies.js';

const sets = { m11: ['Magic 2011', '2010-07-16'] };
const card = (printings) => ({ card_id: 1, name: 'Lightning Bolt', type_line: 'Instant', colors: 'R', in_decks: 0, printings });
const f = (overrides) => ({ ...EMPTY_FILTERS, ...overrides });

test('without copy features the index reads exactly as before', () => {
  const [item] = toItems({ sets, cards: [card([[10, 'm11', '146', 'common', 'nonfoil', 3, 2, 'u']])] });
  assert.equal(item.value, 6);
  assert.equal(item.stacks, undefined);
  assert.equal(item.printings[0].stacks, null);
});

test('stacks roll up into conditions, locations and cost', () => {
  const copySettings = normalizeCopySettings({ trackCondition: true, trackPurchasePrice: true, trackLocations: true });
  const [item] = toItems({
    sets,
    copySettings,
    cards: [card([[10, 'm11', '146', 'common', 'nonfoil', 3, 2, 'u', [
      [1, 2, 'NM', 'en', 5, 1, null, null],
      [2, 1, 'LP', 'ja', null, null, null, null],
    ]]])],
  });
  assert.equal(item.value, 2 * 2 + 2 * 0.85, 'the LP copy is valued at 85%');
  assert.equal(item.value_estimated, true);
  assert.deepEqual(item.conditions, ['NM', 'LP']);
  assert.deepEqual(item.languages, ['en', 'ja']);
  assert.deepEqual(item.location_ids, [5, null]);
  assert.equal(item.cost, 2);
  assert.equal(item.cost_value, 4);
  assert.equal(item.cost_copies, 2);

  assert.equal(filterItems([item], f({ conditions: ['LP'] })).length, 1);
  assert.equal(filterItems([item], f({ conditions: ['HP'] })).length, 0);
  assert.equal(filterItems([item], f({ languages: ['ja'] })).length, 1);
  assert.equal(filterItems([item], f({ locations: ['none'] })).length, 1);
  assert.equal(filterItems([item], f({ locations: ['7'] })).length, 0);
  assert.equal(activeFilterCount(f({ conditions: ['LP'], locations: ['5'] })), 2);

  const groups = groupByLocation([item], [{ id: 5, name: 'Binder', label: 'Binder' }]);
  assert.deepEqual(groups.map((g) => [g.label, g.copies, g.cards]), [['Binder', 2, 1], ['Not put away', 1, 1]]);

  assert.deepEqual(costTotals([item]), { cost: 2, value: 4, gain: 2, gainPct: 100, copies: 2 });
});
