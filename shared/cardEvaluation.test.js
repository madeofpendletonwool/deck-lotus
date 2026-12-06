import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateCard, evaluateDeckCards, roleNeeds, cardRating } from './cardEvaluation.js';

const card = (name, cost, cmc, type, text, extra = {}) => ({ name, mana_cost: cost, cmc, type_line: type, oracle_text: text, quantity: 1, board_type: 'mainboard', ...extra });

test('ratings by score', () => {
  assert.equal(cardRating(80).label, 'Strong slot');
  assert.equal(cardRating(50).label, 'Earns its slot');
  assert.equal(cardRating(20).label, 'Worth reviewing');
});

test('roleNeeds reads short roles from the health checks', () => {
  const needs = roleNeeds([
    { kind: 'role', role: 'ramp', roles: ['ramp'], rating: 'weakness', value: 3, targetValue: 10 },
    { kind: 'role', role: 'draw', roles: ['draw'], rating: 'strength', value: 20, targetValue: 12 },
    { kind: 'curve', rating: 'weakness' },
  ]);
  assert.deepEqual([...needs.short], ['ramp']);
  assert.deepEqual([...needs.plenty], ['draw']);
});

test('a cheap role-player the deck needs, loved on EDHREC, is a strong slot with reasons', () => {
  const elves = card('Llanowar Elves', '{G}', 1, 'Creature — Elf Druid', '{T}: Add {G}.');
  const ctx = { needs: { short: new Set(['ramp']), plenty: new Set() }, edhrec: new Map([['Llanowar Elves', { inclusion: 0.55, synergy: 0.12 }]]), edhrecAvailable: true };
  const e = evaluateCard(elves, ctx);
  assert.equal(e.rating.id, 'strong');
  const texts = e.reasons.map((r) => r.text).join(' | ');
  assert.match(texts, /ramp/);
  assert.match(texts, /55% of this commander's decks/);
  assert.match(texts, /Cheap for what it does/);
  assert.deepEqual(e.roles, ['Ramp']);
});

test('an expensive card with no job that EDHREC does not list is worth reviewing', () => {
  const ogre = card('Big Ogre', '{5}{R}', 6, 'Creature — Ogre', '', { power: '4' });
  const e = evaluateCard(ogre, { edhrec: new Map(), edhrecAvailable: true });
  assert.equal(e.rating.id, 'review');
  assert.ok(e.reasons.some((r) => r.points < 0 && /EDHREC/.test(r.text)));
  assert.ok(e.reasons.some((r) => r.points < 0 && /6 mana/.test(r.text)));
});

test('without EDHREC for the commander, the global rank is used', () => {
  const sol = card('Sol Ring', '{1}', 1, 'Artifact', '{T}: Add {C}{C}.', { edhrec_rank: 1 });
  const e = evaluateCard(sol, {});
  assert.ok(e.reasons.some((r) => /EDHREC rank #1/.test(r.text)));
});

test('lands are rated on their mana', () => {
  const sources = new Map();
  const dual = card('Breeding Pool', '', 0, 'Land — Forest Island', 'As Breeding Pool enters, you may pay 2 life. If you don\'t, it enters tapped.');
  const tapland = card('Guildgate', '', 0, 'Land — Gate', 'Guildgate enters tapped.\n{T}: Add {G}.');
  sources.set(dual, { colors: ['U', 'G'] });
  sources.set(tapland, { colors: ['G'] });
  const ctx = { sources, colors: ['G', 'U'] };
  assert.equal(evaluateCard(dual, ctx).rating.id, 'strong');
  assert.equal(evaluateCard(tapland, ctx).rating.id, 'review');
});

test('evaluateDeckCards covers every card, commander first and unrated', () => {
  const cards = [
    card('Forest', '', 0, 'Basic Land — Forest', '({T}: Add {G}.)', { quantity: 30 }),
    { ...card('Omnath', '{2}{G}', 3, 'Legendary Creature — Elemental', ''), is_commander: 1 },
    card('Cultivate', '{2}{G}', 3, 'Sorcery', 'Search your library for up to two basic land cards, put one onto the battlefield tapped and the other into your hand.'),
  ];
  const out = evaluateDeckCards(cards, { colors: ['G'] });
  assert.equal(out.length, 3);
  assert.equal(out[0].name, 'Omnath');
  assert.equal(out[0].score, null);
  assert.equal(out[1].name, 'Forest');
  assert.equal(out[1].quantity, 30);
});
