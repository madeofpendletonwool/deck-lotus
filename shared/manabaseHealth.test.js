import { test } from 'node:test';
import assert from 'node:assert/strict';
import { karstenLands, manabaseHealth, evaluateManabase, simulateCommanderCast, withLandBase } from './manabaseHealth.js';

const land = (name, text, n = 1, type = 'Land') => ({ name, type_line: type, oracle_text: text, mana_cost: '', cmc: 0, quantity: n, board_type: 'mainboard' });
const spell = (name, cost, cmc, n = 1, type = 'Creature — Bear', text = '', ci = '') => ({ name, mana_cost: cost, cmc, type_line: type, oracle_text: text, quantity: n, board_type: 'mainboard', color_identity: ci });
const forest = (n) => land('Forest', '({T}: Add {G}.)', n, 'Basic Land — Forest');
const island = (n) => land('Island', '({T}: Add {U}.)', n, 'Basic Land — Island');

/** A Simic Commander deck: `lands` basics split between Forest and Island, the rest two-drops. */
function simic(lands, { tapped = 0 } = {}) {
  const cards = [
    { ...spell('Tatyova, Benthic Druid', '{3}{G}{U}', 5, 1, 'Legendary Creature — Merfolk Druid', 'Landfall — Whenever a land you control enters, you gain 1 life and draw a card.', 'G, U'), is_commander: 1 },
    forest(Math.ceil((lands - tapped) / 2)),
    island(Math.floor((lands - tapped) / 2)),
    spell('Bear', '{1}{G}', 2, Math.ceil((99 - lands) / 2), 'Creature — Bear', '', 'G'),
    spell('Fish', '{1}{U}', 2, Math.floor((99 - lands) / 2), 'Creature — Fish', '', 'U'),
  ];
  if (tapped) cards.push(land('Thornwood Falls', 'Thornwood Falls enters tapped.\n{T}: Add {G} or {U}.', tapped));
  return cards;
}

test('Karsten land formula: 99 and 60 cards', () => {
  // 31.42 + 3.13 × 3 − 0.28 × 10 = 38.01
  assert.equal(karstenLands({ avgMv: 3, cheap: 10, size: 99 }), 38);
  // 19.59 + 1.90 × 2 − 0.28 × 4 = 22.27
  assert.equal(karstenLands({ avgMv: 2, cheap: 4, size: 60 }), 22.3);
  // A 40-card deck scales the 60-card formula
  assert.equal(karstenLands({ avgMv: 3, cheap: 0, size: 40 }), 16.9);
});

test('every check reports a value, a target, a rating and its source', () => {
  const r = manabaseHealth(simic(37), { commander: true, fullSize: 99, trials: 2000 });
  assert.equal(r.checks.length, 10);
  for (const c of r.checks) {
    assert.ok(c.label && c.display && c.target, c.id);
    assert.ok(c.source?.label, `${c.id} has a source`);
    if (c.applies !== false) assert.ok(['strength', 'adequate', 'caution', 'weakness'].includes(c.rating), c.id);
  }
  assert.ok(r.score >= 0 && r.score <= 100);
  assert.equal(r.breakdown.reduce((s, b) => s + b.weight, 0).toFixed(0), '100');
});

test('land count follows the formula and flags too few lands', () => {
  const good = manabaseHealth(simic(32), { commander: true, fullSize: 99, trials: 500 });
  const landCheck = good.checks.find((c) => c.id === 'land-count');
  // All two-drops: 31.42 + 3.13 × 2 = 37.68
  assert.equal(landCheck.targetValue, 37.7);
  assert.equal(landCheck.rating, 'weakness');
  const right = manabaseHealth(simic(38), { commander: true, fullSize: 99, trials: 500 }).checks.find((c) => c.id === 'land-count');
  assert.equal(right.rating, 'strength');
});

test('tapped lands are counted and listed', () => {
  const r = manabaseHealth(simic(37, { tapped: 6 }), { commander: true, fullSize: 99, trials: 500 });
  const t = r.checks.find((c) => c.id === 'tapped-lands');
  assert.equal(t.cards[0].name, 'Thornwood Falls');
  assert.equal(t.rating, 'caution');
});

test('commander castability is seeded: same deck, same numbers; more lands, sooner', () => {
  const deck = simic(37);
  const library = deck.filter((c) => !c.is_commander);
  const commander = deck.filter((c) => c.is_commander);
  const a = simulateCommanderCast(library, commander, { trials: 3000, seed: 7 });
  const b = simulateCommanderCast(library, commander, { trials: 3000, seed: 7 });
  assert.deepEqual(a.byTurn.get('Tatyova, Benthic Druid'), b.byTurn.get('Tatyova, Benthic Druid'));
  const few = simic(30);
  const c = simulateCommanderCast(few.filter((x) => !x.is_commander), commander, { trials: 3000, seed: 7 });
  const t5 = (r) => r.byTurn.get('Tatyova, Benthic Druid')[5];
  assert.ok(t5(a) > t5(c), `${t5(a)} > ${t5(c)}`);
  // Only lands make mana here, so turn five needs five lands: comfortably under certain
  assert.ok(t5(a) > 0.3 && t5(a) < 0.8, String(t5(a)));
});

test('ramp makes the commander come down sooner', () => {
  const base = simic(36);
  const withRamp = [...base.filter((c) => c.name !== 'Bear'), spell('Bear', '{1}{G}', 2, 22, 'Creature — Bear', '', 'G'),
    spell('Llanowar Elves', '{G}', 1, 10, 'Creature — Elf Druid', '{T}: Add {G}.', 'G')];
  const lib = (d) => d.filter((c) => !c.is_commander);
  const cmd = base.filter((c) => c.is_commander);
  const p0 = simulateCommanderCast(lib(base), cmd, { trials: 3000 }).byTurn.get('Tatyova, Benthic Druid')[5];
  const p1 = simulateCommanderCast(lib(withRamp), cmd, { trials: 3000 }).byTurn.get('Tatyova, Benthic Druid')[5];
  assert.ok(p1 > p0 + 0.1, `${p1} vs ${p0}`);
});

test('evaluateManabase scores a hypothetical land set without touching the spells', () => {
  const deck = simic(37);
  const allForest = [forest(37)];
  const swapped = withLandBase(deck, allForest);
  assert.equal(swapped.filter((c) => c.name === 'Island').length, 0);
  assert.equal(swapped.find((c) => c.name === 'Bear').quantity, 31);
  const before = manabaseHealth(deck, { commander: true, fullSize: 99, trials: 500 });
  const after = evaluateManabase(deck, allForest, { commander: true, fullSize: 99, trials: 500 });
  // No Islands: Tatyova's blue pip can't be paid, so the commander check and the score drop
  assert.equal(after.checks.find((c) => c.id === 'commander-cast').value, 0);
  assert.ok(after.score < before.score);
});

test('unfinished decks scale the land target', () => {
  const half = [
    { ...spell('Tatyova, Benthic Druid', '{3}{G}{U}', 5, 1, 'Legendary Creature — Merfolk Druid', '', 'G, U'), is_commander: 1 },
    forest(8), island(7), spell('Bear', '{1}{G}', 2, 13, 'Creature — Bear', '', 'G'), spell('Fish', '{1}{U}', 2, 12, 'Creature — Fish', '', 'U'),
  ];
  const r = manabaseHealth(half, { commander: true, fullSize: 99, trials: 500 });
  assert.equal(r.stats.unfinished, true);
  const landCheck = r.checks.find((c) => c.id === 'land-count');
  assert.ok(landCheck.targetValue > 14 && landCheck.targetValue < 17, String(landCheck.targetValue));
  assert.ok(['strength', 'adequate'].includes(landCheck.rating));
});

test('60-card decks skip the commander checks', () => {
  const deck = [land('Mountain', '({T}: Add {R}.)', 22, 'Basic Land — Mountain'), spell('Shock', '{R}', 1, 38, 'Instant', 'Shock deals 2 damage to any target.', 'R')];
  const r = manabaseHealth(deck, { commander: false, fullSize: 60 });
  assert.ok(!r.checks.some((c) => c.id === 'commander-cast' || c.id === 'acceleration'));
  // 19.59 + 1.90 × 1 = 21.49
  assert.equal(r.checks.find((c) => c.id === 'land-count').targetValue, 21.5);
});
