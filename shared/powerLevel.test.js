import { test } from 'node:test';
import assert from 'node:assert/strict';
import { powerLevel, rankQuality, tierFor, applyBracket, BRACKET_BANDS } from './powerLevel.js';

const card = (name, cost, cmc, type, text, n = 1, rank = 5000) => ({ name, mana_cost: cost, cmc, type_line: type, oracle_text: text, quantity: n, board_type: 'mainboard', edhrec_rank: rank });
const forest = (n) => ({ name: 'Forest', type_line: 'Basic Land — Forest', oracle_text: '', quantity: n, board_type: 'mainboard' });

function casual() {
  return [
    { ...card('Big Commander', '{5}{G}{G}', 7, 'Legendary Creature — Beast', ''), is_commander: 1 },
    forest(38),
    card('Vanilla', '{3}{G}', 4, 'Creature — Beast', '', 61, 18000),
  ];
}

function tuned() {
  return [
    { ...card('Small Commander', '{G}', 1, 'Legendary Creature — Elf', '{T}: Add {G}.'), is_commander: 1 },
    forest(30),
    card('Sol Ring', '{1}', 1, 'Artifact', '{T}: Add {C}{C}.', 1, 1),
    card('Elf', '{G}', 1, 'Creature — Elf', '{T}: Add {G}.', 9, 40),
    card('Tutor', '{1}{G}', 2, 'Sorcery', 'Search your library for a creature card, reveal it, put it into your hand, then shuffle.', 8, 60),
    card('Snap', '{G}', 1, 'Instant', 'Destroy target artifact or enchantment.', 10, 80),
    card('Value', '{1}{G}', 2, 'Creature — Elf', '', 40, 150),
  ];
}

test('rank quality is a log scale from rank 1 to 25,000', () => {
  assert.equal(rankQuality(1), 1);
  assert.equal(rankQuality(25000), 0);
  assert.equal(rankQuality(null), 0);
  assert.ok(Math.abs(rankQuality(158) - 0.5) < 0.01);
});

test('a tuned list outscores a pile of vanilla creatures, with a reason for each part', () => {
  const low = powerLevel(casual());
  const high = powerLevel(tuned(), { combos: [{ cards: ['Small Commander', 'Sol Ring'], bracket: 'R' }] });
  assert.ok(high.score > low.score + 40, `${high.score} vs ${low.score}`);
  assert.equal(low.tier.id, 'casual');
  assert.ok(['high', 'cedh'].includes(high.tier.id), high.tier.id);
  assert.equal(high.components.reduce((s, c) => s + c.weight, 0).toFixed(2), '1.00');
  for (const c of high.components) assert.ok(c.label && c.note, c.id);
  assert.equal(high.components.find((c) => c.id === 'tutors').cards[0].quantity, 8);
  assert.match(high.components.find((c) => c.id === 'commander').display, /combo piece/);
});

test('combos weigh by Spellbook bracket tag', () => {
  const combos = (list) => powerLevel(casual(), { combos: list }).components.find((c) => c.id === 'combos');
  const casualCombos = combos([{ cards: ['A', 'B'], bracket: 'E' }, { cards: ['C', 'D'], bracket: 'C' }]);
  const ruthless = combos([{ cards: ['A', 'B'], bracket: 'R' }]);
  assert.equal(ruthless.points, 90);
  assert.ok(casualCombos.points < 15, String(casualCombos.points));
  assert.equal(ruthless.cards[0].detail, 'Ruthless');
});

test('the bracket hook keeps the score inside the bracket band', () => {
  const free = powerLevel(tuned());
  const capped = powerLevel(tuned(), { bracket: { bracket: 2 } });
  assert.equal(capped.score, Math.min(free.raw, BRACKET_BANDS[2][1]));
  assert.equal(capped.bracket.bracket, 2);
  assert.equal(capped.bracket.adjusted, free.raw > BRACKET_BANDS[2][1]);
  assert.equal(powerLevel(casual(), { bracket: 5 }).score, 80);
  assert.deepEqual(applyBracket(40, null), { score: 40, bracket: null, band: null });
});

test('tiers', () => {
  assert.equal(tierFor(0).label, 'Casual');
  assert.equal(tierFor(55).label, 'Optimized');
  assert.equal(tierFor(90).label, 'cEDH');
});
