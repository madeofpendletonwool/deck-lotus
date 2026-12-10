import { test } from 'node:test';
import assert from 'node:assert/strict';
import { simulateDrafts, createSimulation, poolPair, castableIn, PLAYABLES_NEEDED } from './cubeSim.js';

const COLORS = ['W', 'U', 'B', 'R', 'G'];
let id = 0;
const make = (colors, extra = {}) => ({
  deck_card_id: ++id,
  name: `Card ${id}`,
  colors: colors.join(', '),
  mana_cost: colors.map((c) => `{${c}}`).join('') || '{2}',
  type_line: 'Creature — Test',
  oracle_text: '',
  cmc: 2,
  edhrec_rank: 100 + id * 7,
  quantity: 1,
  board_type: 'mainboard',
  ...extra,
});

/** 360 cards: 60 per color, 30 colorless, 30 dual lands. */
function testCube() {
  id = 0;
  const cards = [];
  for (const c of COLORS) for (let i = 0; i < 60; i++) cards.push(make([c]));
  for (let i = 0; i < 30; i++) cards.push(make([]));
  const pairs = ['WU', 'UB', 'BR', 'RG', 'WG', 'WB', 'UR', 'BG', 'WR', 'UG'];
  for (let i = 0; i < 30; i++) {
    const [a, b] = pairs[i % 10].split('');
    cards.push(make([], { type_line: 'Land', mana_cost: '', oracle_text: `{T}: Add {${a}} or {${b}}.`, name: `Dual ${i}` }));
  }
  return cards;
}

test('castableIn: colorless always, gold needs both, hybrid either', () => {
  assert.ok(castableIn(make([]), 'WU'));
  assert.ok(castableIn(make(['W']), 'WU'));
  assert.ok(!castableIn(make(['W', 'B']), 'WU'));
  assert.ok(castableIn(make(['W', 'B'], { mana_cost: '{W/B}{W/B}' }), 'WU'));
});

test('poolPair follows the pool\'s colors', () => {
  const picks = [make(['G']), make(['G']), make(['U']), make(['U']), make(['R'])];
  assert.equal(poolPair(picks), 'UG');
});

test('a balanced cube: every seat gets a pair, shares add up, results repeat with a seed', () => {
  const cards = testCube();
  const a = simulateDrafts(cards, { runs: 20, seed: 7 });
  const b = simulateDrafts(cards, { runs: 20, seed: 7 });
  assert.equal(a.drafts, 20);
  assert.equal(a.cardsPerDraft, 360);
  assert.equal(a.seenShare, 1);
  assert.ok(Math.abs(a.pairs.reduce((s, p) => s + p.share, 0) - 1) < 1e-9);
  assert.deepEqual(a.pairs.map((p) => p.seats), b.pairs.map((p) => p.seats));
  // 45 picks, mostly in two colors: a deck's worth of playables
  assert.ok(a.avgPlayables >= PLAYABLES_NEEDED, `avg playables ${a.avgPlayables}`);
  // 60 of 330 colored-or-colorless spells per color: about 2.5 of each color per 15-card pack
  for (const c of a.packs.perColor) assert.ok(c.avg > 1.8 && c.avg < 3.2, `${c.color} ${c.avg}`);
  assert.ok(a.cards.every((c) => c.avgPick === null || (c.avgPick >= 1 && c.avgPick <= 15)));
});

test('a color that is mostly missing shows up as rarely drafted and often empty in packs', () => {
  const cards = testCube().filter((c, i) => !(c.colors === 'G' && i % 6 !== 0)); // keep 10 green cards
  const r = simulateDrafts(cards, { runs: 20, seed: 3, seats: 6 });
  const green = r.packs.perColor.find((c) => c.color === 'G');
  const white = r.packs.perColor.find((c) => c.color === 'W');
  assert.ok(green.emptyRate > white.emptyRate);
  const greenShare = r.pairs.filter((p) => p.id.includes('G')).reduce((s, p) => s + p.share, 0);
  assert.ok(greenShare < 0.25, `green seats ${greenShare}`);
});

test('archetypes: seats in the archetype\'s colors and how many tagged cards they get', () => {
  const cards = testCube().map((c) => (/^(W|U)$/.test(c.colors) ? { ...c, tags: JSON.stringify(['Fliers']) } : c));
  const r = simulateDrafts(cards, { runs: 10, seed: 5, archetypes: [{ name: 'Fliers', colors: 'WU' }] });
  const fliers = r.archetypes[0];
  assert.ok(fliers.seatShare > 0);
  assert.ok(fliers.avgCards >= 8, `${fliers.avgCards}`);
});

test('steps report progress and stop at the run count', () => {
  const sim = createSimulation(testCube(), { runs: 7, seed: 1 });
  assert.equal(sim.step(5), 5);
  assert.equal(sim.step(5), 7);
  assert.ok(sim.finished);
});

test('a cube too small to deal packs finishes without results', () => {
  const r = simulateDrafts(testCube().slice(0, 10), { runs: 5 });
  assert.equal(r.packSize, 0);
});

test('color shares: of the cube vs of what ends up in decks', () => {
  const r = simulateDrafts(testCube(), { runs: 10, seed: 9 });
  const sum = r.colors.reduce((s, c) => s + c.playedShare, 0);
  assert.ok(Math.abs(sum - 1) < 1e-9);
  for (const c of r.colors) assert.ok(c.playRate > 0.5 && c.playRate <= 1, `${c.color} ${c.playRate}`);
});
