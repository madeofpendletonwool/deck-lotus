import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleTargets, needFor, signalOf, costOf, scoreCandidates, pairCuts, greedyFill, planUpgrades, cardRoles } from './upgrades.js';

// Roles by name, so the tests don't depend on reading rules text
const ROLES = {
  'Cultivate': ['ramp'], 'Rampant Growth': ['ramp'], 'Llanowar Elves': ['ramp', 'threat'], 'Mind Stone': ['ramp'],
  'Rhystic Study': ['draw'], 'Divination': ['draw'], 'Swords to Plowshares': ['removal'], 'Murder': ['removal'],
  'Grizzly Bears': ['threat'],
};
const detect = (c) => new Set(ROLES[c.name] || []);

test('role targets scale with deck size', () => {
  assert.equal(roleTargets({ commander: true, deckSize: 100 }).ramp, 10);
  assert.equal(roleTargets({ commander: false, deckSize: 60 }).removal, 6);
});

test('need: short roles weigh up to 2x, full ones 0.6x, untargeted 1x', () => {
  const targets = { ramp: 10 };
  assert.equal(needFor('ramp', {}, targets), 2);
  assert.equal(needFor('ramp', { ramp: 5 }, targets), 1.5);
  assert.equal(needFor('ramp', { ramp: 12 }, targets), 0.6);
  assert.equal(needFor('threat', {}, targets), 1);
});

test('signal uses EDHREC inclusion and positive synergy, else rank', () => {
  assert.equal(signalOf({ inclusion: 0.5, synergy: 0.2 }), 0.7);
  assert.equal(signalOf({ inclusion: 0.5, synergy: -0.2 }), 0.5);
  assert.equal(signalOf({ edhrec_rank: 1000 }), 0.5);
});

test('cost: free copies cost nothing, other decks only when allowed', () => {
  assert.equal(costOf({ source: 'free', price: 5 }), 0);
  assert.equal(costOf({ source: 'decks', price: 5 }), 5);
  assert.equal(costOf({ source: 'decks', price: 5 }, { useDecks: true }), 0);
  assert.equal(costOf({ source: 'buy', price: null }), null);
});

const deckCards = [
  { deck_card_id: 1, name: 'Mind Stone', inclusion: 0.05, type_line: 'Artifact' },
  { deck_card_id: 2, name: 'Divination', inclusion: 0.01, type_line: 'Sorcery' },
  { deck_card_id: 3, name: 'Grizzly Bears', inclusion: 0.0, type_line: 'Creature — Bear' },
  { deck_card_id: 4, name: 'Kinnan', inclusion: 0, is_commander: true, type_line: 'Legendary Creature' },
  { deck_card_id: 5, name: 'Forest', type_line: 'Basic Land — Forest', quantity: 30 },
];
const candidates = [
  { card_id: 10, name: 'Cultivate', inclusion: 0.6, synergy: 0, price: 0.5, source: 'buy', type_line: 'Sorcery' },
  { card_id: 11, name: 'Rhystic Study', inclusion: 0.4, synergy: 0.1, price: 40, source: 'buy', type_line: 'Enchantment' },
  { card_id: 12, name: 'Swords to Plowshares', inclusion: 0.5, synergy: 0, price: 2, source: 'free', type_line: 'Instant' },
  { card_id: 13, name: 'Murder', inclusion: 0.2, synergy: 0, price: 0.25, source: 'decks', type_line: 'Instant' },
];

test('owned copies come first, then score', () => {
  const { scored } = scoreCandidates(candidates, { deckCards, commander: true, detect });
  assert.equal(scored[0].name, 'Swords to Plowshares');
  assert.equal(scored[0].cost, 0);
  // Murder is in another deck and that isn't allowed, so it's priced
  assert.equal(scored.find((c) => c.name === 'Murder').cost, 0.25);
  assert.ok(scored.findIndex((c) => c.name === 'Cultivate') < scored.findIndex((c) => c.name === 'Rhystic Study'), '$40 drops Rhystic down');

  const removal = scoreCandidates(candidates, { deckCards, commander: true, detect, role: 'removal' }).scored;
  assert.deepEqual(removal.map((c) => c.name).sort(), ['Murder', 'Swords to Plowshares']);
});

test('cuts pair with the weakest card in the same role, never commanders or basics, each once', () => {
  const { scored } = scoreCandidates(candidates, { deckCards, commander: true, detect });
  const paired = pairCuts(scored, deckCards, { detect });
  const byName = Object.fromEntries(paired.map((p) => [p.name, p]));
  assert.equal(byName.Cultivate.cut.name, 'Mind Stone');
  assert.equal(byName.Cultivate.cutReason, 'role');
  // No removal in the deck: the weakest nonland card left goes, best candidates first
  assert.equal(byName['Swords to Plowshares'].cut.name, 'Grizzly Bears');
  assert.equal(byName['Swords to Plowshares'].cutReason, 'weakest');
  assert.equal(byName.Murder.cut.name, 'Divination');
  // Divination is taken and nothing else is weaker than Rhystic Study: an add, no cut
  assert.equal(byName['Rhystic Study'].cut, null);
  assert.ok(!paired.some((p) => p.cut?.is_commander || /Basic/.test(p.cut?.type_line || '')));
});

test('greedy fill keeps to the budget and the swap count, with a running total', () => {
  const rows = [{ cost: 0 }, { cost: 3 }, { cost: 10 }, { cost: 1.5 }, { cost: null }, { cost: 0.5 }];
  const { rows: out, total, count } = greedyFill(rows, { budget: 5, max: 4 });
  assert.deepEqual(out.map((r) => r.picked), [true, true, false, true, false, true]);
  assert.deepEqual(out.map((r) => r.running), [0, 3, null, 4.5, null, 5]);
  assert.equal(total, 5);
  assert.equal(count, 4);
  assert.equal(greedyFill(rows, { budget: 100, max: 2 }).count, 2);
});

test('planUpgrades puts it together', () => {
  const plan = planUpgrades(candidates, { deckCards, commander: true, detect, budget: 1, max: 10 });
  assert.deepEqual(plan.rows.filter((r) => r.picked).map((r) => r.name), ['Swords to Plowshares', 'Cultivate', 'Murder']);
  assert.equal(plan.total, 0.75);
});

test('lands get the land role and nothing else', () => {
  assert.deepEqual([...cardRoles({ name: 'Forest', type_line: 'Basic Land — Forest' }, detect)], ['land']);
});
