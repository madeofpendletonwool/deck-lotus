import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  answersOf,
  detectRoles,
  rolesOf,
  analyzeRoles,
  analyzeManaDemand,
  sourcesNeeded,
  analyzeArchetypes,
  findNearDuplicates,
  analyzeChurn,
  compareCubes,
  nameKey,
  normalizeArchetypes,
} from './cubeInsights.js';

const card = (name, type_line, oracle_text, mana_cost = '', colors = '', extra = {}) => ({
  name, type_line, oracle_text, mana_cost, colors, cmc: extra.cmc ?? 0, quantity: 1, board_type: 'mainboard', ...extra,
});

const targets = (c) => [...new Set(answersOf(c).map((a) => a.target))].sort();

const bolt = card('Lightning Bolt', 'Instant', 'Lightning Bolt deals 3 damage to any target.', '{R}', 'R', { cmc: 1 });
const shock = card('Shock', 'Instant', 'Shock deals 2 damage to any target.', '{R}', 'R', { cmc: 1 });
const swords = card('Swords to Plowshares', 'Instant', 'Exile target creature. Its controller gains life equal to its power.', '{W}', 'W', { cmc: 1 });
const disenchant = card('Disenchant', 'Instant', 'Destroy target artifact or enchantment.', '{1}{W}', 'W', { cmc: 2 });
const wrath = card('Wrath of God', 'Sorcery', "Destroy all creatures. They can't be regenerated.", '{2}{W}{W}', 'W', { cmc: 4 });
const counterspell = card('Counterspell', 'Instant', 'Counter target spell.', '{U}{U}', 'U', { cmc: 2 });
const duress = card('Duress', 'Sorcery', 'Target opponent reveals their hand. You choose a noncreature, nonland card from it. That player discards that card.', '{B}', 'B', { cmc: 1 });
const humiliate = card('Humiliate', 'Sorcery', 'Target opponent reveals their hand. You choose a nonland card from it. That player discards that card. Put a +1/+1 counter on a creature you control.', '{W}{B}', 'B, W', { cmc: 2 });
const vindicate = card('Vindicate', 'Sorcery', 'Destroy target permanent.', '{1}{W}{B}', 'B, W', { cmc: 3 });
const chupacabra = card('Ravenous Chupacabra', 'Creature — Chupacabra Horror', 'When Ravenous Chupacabra enters the battlefield, destroy target creature an opponent controls.', '{2}{B}{B}', 'B', { cmc: 4 });
const rip = card('Rest in Peace', 'Enchantment', "When Rest in Peace enters the battlefield, exile all graveyards.\nIf a card or token would be put into a graveyard from anywhere, exile it instead.", '{1}{W}', 'W', { cmc: 2 });
const edict = card('Diabolic Edict', 'Instant', 'Target player sacrifices a creature.', '{1}{B}', 'B', { cmc: 2 });
const bounce = card('Into the Roil', 'Instant', 'Kicker {1}{U}\nReturn target nonland permanent to its owner\'s hand. If this spell was kicked, draw a card.', '{1}{U}', 'U', { cmc: 2 });
const elves = card('Llanowar Elves', 'Creature — Elf Druid', '{T}: Add {G}.', '{G}', 'G', { cmc: 1 });
const tutor = card('Demonic Tutor', 'Sorcery', 'Search your library for a card, put that card into your hand, then shuffle.', '{1}{B}', 'B', { cmc: 2 });
const rampant = card('Rampant Growth', 'Sorcery', 'Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.', '{1}{G}', 'G', { cmc: 2 });
const divination = card('Divination', 'Sorcery', 'Draw two cards.', '{2}{U}', 'U', { cmc: 3 });
const bombardment = card('Goblin Bombardment', 'Enchantment', 'Sacrifice a creature: Goblin Bombardment deals 1 damage to any target.', '{1}{R}', 'R', { cmc: 2 });
const raise = card('Raise Dead', 'Sorcery', 'Return target creature card from your graveyard to your hand.', '{B}', 'B', { cmc: 1 });
const fetch = card('Flooded Strand', 'Land', '{T}, Pay 1 life, Sacrifice Flooded Strand: Search your library for a Plains or Island card, put it onto the battlefield, then shuffle.');
const giant = card('Hill Giant', 'Creature — Giant', '', '{3}{R}', 'R', { cmc: 4 });
const ancestral = card('Opt', 'Instant', 'Scry 1.\nDraw a card.', '{U}', 'U', { cmc: 1 });

test('answers: removal, by target', () => {
  assert.deepEqual(targets(bolt), ['creature', 'planeswalker']);
  assert.deepEqual(targets(swords), ['creature']);
  assert.deepEqual(targets(disenchant), ['artifact', 'enchantment']);
  assert.deepEqual(targets(vindicate), ['artifact', 'creature', 'enchantment', 'land', 'planeswalker']);
  assert.deepEqual(targets(chupacabra), ['creature']);
  assert.deepEqual(targets(edict), ['creature']);
  assert.deepEqual(targets(bounce), ['artifact', 'creature', 'enchantment', 'planeswalker']);
});

test('answers: stack, hand, graveyard and speed', () => {
  assert.deepEqual(targets(counterspell), ['stack']);
  assert.deepEqual(targets(duress), ['hand']);
  assert.deepEqual(targets(humiliate), ['hand']);
  assert.deepEqual(targets(rip), ['graveyard']);
  assert.equal(answersOf(swords)[0].instant, true);
  assert.equal(answersOf(chupacabra)[0].instant, false);
  assert.equal(answersOf(wrath)[0].sweep, true);
});

test('answers: nothing to answer', () => {
  assert.deepEqual(answersOf(giant), []);
  assert.deepEqual(answersOf(raise), []);
  assert.deepEqual(answersOf(elves), []);
  // Your own creature as a cost isn't removal
  assert.deepEqual(targets(card('Altar', 'Artifact', 'Sacrifice a creature you control: Add {C}{C}.')), []);
});

test('roles', () => {
  assert.ok(detectRoles(bolt).has('removal'));
  assert.ok(detectRoles(bolt).has('reach'));
  assert.ok(detectRoles(wrath).has('sweeper'));
  assert.ok(!detectRoles(wrath).has('removal'));
  assert.ok(detectRoles(counterspell).has('counter'));
  assert.ok(detectRoles(duress).has('discard'));
  assert.ok(detectRoles(rip).has('graveyard-hate'));
  assert.ok(detectRoles(elves).has('ramp'));
  assert.ok(detectRoles(elves).has('threat'));
  assert.ok(detectRoles(rampant).has('ramp'));
  assert.ok(!detectRoles(rampant).has('tutor'));
  assert.ok(detectRoles(tutor).has('tutor'));
  assert.ok(detectRoles(divination).has('draw'));
  assert.ok(!detectRoles(ancestral).has('draw'), 'a cantrip is not card advantage');
  assert.ok(detectRoles(bombardment).has('sac-outlet'));
  assert.ok(detectRoles(raise).has('recursion'));
  assert.ok(!detectRoles(fetch).has('ramp'), 'lands are not ramp');
  assert.ok(detectRoles(card('Raise the Alarm', 'Instant', 'Create two 1/1 white Soldier creature tokens.')).has('tokens'));
});

test('tags correct roles', () => {
  const tagged = { ...giant, tags: JSON.stringify(['removal', 'not:threat']) };
  const roles = rolesOf(tagged);
  assert.ok(roles.has('removal'));
  assert.ok(!roles.has('threat'));
  assert.ok(rolesOf({ ...divination, tags: ['Card advantage'] }).has('draw'));
});

test('analyzeRoles counts gold answers toward both colors', () => {
  const r = analyzeRoles([vindicate, swords, counterspell, giant, { ...bolt, board_type: 'maybeboard' }]);
  assert.equal(r.answers.creature.W.count, 2);
  assert.equal(r.answers.creature.B.count, 1);
  assert.equal(r.answers.creature.R.count, 0, 'maybeboard is ignored');
  assert.equal(r.answers.creature.W.instant, 1);
  assert.equal(r.answers.stack.U.count, 1);
  assert.equal(r.roles.removal.M.count, 1);
  assert.equal(r.perColor.R.threats, 1);
});

test('mana demand follows Karsten', () => {
  // A single pip on turn four is easy to splash; UU on turn two is not
  assert.ok(sourcesNeeded(1, 4) <= 6);
  assert.ok(sourcesNeeded(2, 2) >= 11);
  const d = analyzeManaDemand([counterspell, giant, wrath, vindicate,
    card('Absorb', 'Instant', 'Counter target spell. You gain 3 life.', '{W}{U}{U}', 'U, W', { cmc: 3 })]);
  assert.equal(d.colors.U.cards, 2);
  assert.equal(d.colors.U.buckets.heavy.count, 2);
  assert.equal(d.colors.R.buckets.splash.count, 1);
  assert.equal(d.pairs.WB.gold, 1);
  assert.equal(d.pairs.WU.hard.length, 1, 'WUU on three wants more than 17 sources between the colors');
});

test('archetypes: tags, off-color cards and signposts', () => {
  const t = (c, ...tags) => ({ ...c, tags: JSON.stringify(tags) });
  const a = analyzeArchetypes([
    t(bombardment, 'Sacrifice', 'payoff'),
    t(raise, 'sacrifice', 'enabler'),
    t(swords, 'Sacrifice'),
    humiliate,
    t(vindicate, 'Sacrifice'),
  ], [{ name: 'Sacrifice', colors: 'BR' }, { name: 'Spells', colors: 'UR' }]);
  const sac = a.archetypes.find((x) => x.name === 'Sacrifice');
  assert.equal(sac.count, 4);
  assert.equal(sac.onColor, 2);
  assert.deepEqual(sac.offColor.map((c) => c.name).sort(), ['Swords to Plowshares', 'Vindicate']);
  assert.equal(sac.payoffs, 1);
  assert.equal(sac.enablers, 1);
  assert.deepEqual(a.untaggedGold.map((c) => c.name), ['Humiliate']);
  assert.deepEqual(a.offPair.map((c) => c.name), ['Vindicate']);
  assert.ok(a.archetypes.find((x) => x.name === 'Spells').count === 0);
});

test('normalizeArchetypes drops blanks and duplicates and orders colors', () => {
  assert.deepEqual(normalizeArchetypes([{ name: ' Reanimator ', colors: 'bu' }, { name: 'reanimator', colors: 'G' }, { name: '' }]), [{ name: 'Reanimator', colors: 'UB' }]);
});

test('near-duplicates find functional reprints, not unrelated cards', () => {
  const groups = findNearDuplicates([bolt, shock, duress, humiliate, swords, counterspell, giant]);
  const names = groups.map((g) => g.cards.map((c) => c.name).sort().join(' + '));
  assert.ok(names.includes('Lightning Bolt + Shock'));
  assert.ok(names.some((n) => n.includes('Duress') && n.includes('Humiliate')));
  assert.ok(!names.some((n) => n.includes('Counterspell')));
});

test('churn by color, mainboard only', () => {
  const changes = [
    { action: 'add', card_name: 'Lightning Bolt', quantity: 1, board_type: 'mainboard', created_at: '2026-10-02 10:00:00' },
    { action: 'remove', card_name: 'Hill Giant', quantity: 1, board_type: 'mainboard', created_at: '2026-11-05 10:00:00', type_line: 'Creature — Giant', colors: 'R', mana_cost: '{3}{R}' },
    { action: 'remove', card_name: 'Duress', quantity: 1, board_type: 'mainboard', created_at: '2026-11-06 10:00:00', type_line: 'Sorcery', colors: 'B' },
    { action: 'add', card_name: 'Duress', quantity: 1, board_type: 'maybeboard', created_at: '2026-11-06 10:00:00' },
  ];
  const c = analyzeChurn(changes, [bolt, shock]);
  const red = c.categories.find((x) => x.id === 'R');
  assert.equal(red.added, 1);
  assert.equal(red.cut, 1);
  assert.equal(red.churn, 0.5);
  assert.equal(c.categories.find((x) => x.id === 'B').cut, 1);
  assert.deepEqual(c.months.map((m) => m.month), ['2026-10', '2026-11']);
  assert.equal(analyzeChurn(changes, [bolt], { since: '2026-11-01' }).count, 2);
});

test('compareCubes', () => {
  const r = compareCubes([bolt, shock, swords], [{ ...bolt, name: 'lightning bolt' }, counterspell, swords]);
  assert.equal(r.shared, 2);
  assert.deepEqual(r.onlyOurs.map((c) => c.name), ['Shock']);
  assert.deepEqual(r.onlyTheirs.map((c) => c.name), ['Counterspell']);
  assert.ok(Math.abs(r.overlap - 2 / 3) < 1e-9);
  assert.equal(nameKey('Fire // Ice'), 'fire');
});

test('churn since a version uses the change id, not the second it was saved in', () => {
  const at = '2026-11-06 10:00:00';
  const changes = [
    { id: 1, action: 'add', card_name: 'Shock', quantity: 1, board_type: 'mainboard', created_at: at },
    { id: 2, action: 'add', card_name: 'Lightning Bolt', quantity: 1, board_type: 'mainboard', created_at: at },
  ];
  assert.equal(analyzeChurn(changes, [bolt, shock], { since: at, afterId: 1 }).count, 1);
});
