import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckProfile, scoreCard, matchNewCards, fitSummary } from './newCardFit.js';

const legal = JSON.stringify({ commander: 'Legal', modern: 'Legal', legacy: 'Legal', vintage: 'Legal', pauper: null });
const card = (name, o = {}) => ({
  name,
  type_line: 'Creature — Goblin',
  oracle_text: '',
  subtypes: 'Goblin',
  keywords: '',
  color_identity: 'R',
  legalities: legal,
  quantity: 1,
  board_type: 'mainboard',
  ...o,
});

function goblinDeck() {
  const cards = [
    card('Krenko, Mob Boss', { is_commander: 1, type_line: 'Legendary Creature — Goblin Warrior', subtypes: 'Goblin, Warrior', oracle_text: '{T}: Create X 1/1 red Goblin creature tokens, where X is the number of Goblins you control.' }),
  ];
  for (let i = 0; i < 20; i++) cards.push(card(`Goblin ${i}`, { keywords: i < 9 ? 'Haste' : '' }));
  for (let i = 0; i < 10; i++) cards.push(card(`Burn ${i}`, { type_line: 'Instant', subtypes: '', oracle_text: 'Lightning deals 3 damage to any target.' }));
  for (let i = 0; i < 30; i++) cards.push(card('Mountain', { type_line: 'Basic Land — Mountain', subtypes: 'Mountain', quantity: 1 }));
  return deckProfile({ id: 1, name: 'Krenko Goblins', format: 'commander' }, cards);
}

test('a deck led by a Goblin commander is a Goblin tribe', () => {
  const p = goblinDeck();
  assert.equal(p.tribes[0].type, 'Goblin');
  assert.ok(p.tribes[0].fromCommander);
  assert.deepEqual(p.colors, ['R']);
  assert.ok(p.keywords.some((k) => k.name === 'Haste'));
});

test('a new Goblin with haste fits, with the reason spelled out', () => {
  const fit = scoreCard(card('Goblin Upstart', { keywords: 'Haste' }), goblinDeck());
  assert.ok(fit);
  assert.deepEqual(fit.reasons.slice(0, 2).map((r) => r.label), ['Goblin', 'haste']);
  assert.equal(fit.summary, 'Goblin, haste: fits Krenko Goblins (tribal Goblins)');
});

test('cards that care about the tribe fit too', () => {
  const lord = card('Goblin Banner', { type_line: 'Artifact', subtypes: '', color_identity: '', oracle_text: 'Goblins you control get +1/+0.' });
  assert.ok(scoreCard(lord, goblinDeck()));
});

test('off-color, illegal, already-played and unrelated cards do not fit', () => {
  const p = goblinDeck();
  assert.equal(scoreCard(card('Blue Goblin', { color_identity: 'U' }), p), null);
  assert.equal(scoreCard(card('Banned Goblin', { legalities: JSON.stringify({ commander: 'Banned' }) }), p), null);
  assert.equal(scoreCard(card('Goblin 3'), p), null);
  // Red removal shares a role, but roles alone are never enough
  assert.equal(scoreCard(card('Shock', { type_line: 'Instant', subtypes: '', oracle_text: 'Shock deals 2 damage to any target.' }), p), null);
});

test('a non-commander deck uses the colors it plays', () => {
  const cards = [];
  for (let i = 0; i < 12; i++) cards.push(card(`Counter ${i}`, { type_line: 'Instant', subtypes: '', color_identity: 'U', oracle_text: 'Put a +1/+1 counter on target creature.' }));
  for (let i = 0; i < 10; i++) cards.push(card(`Bear ${i}`, { type_line: 'Creature — Bear', subtypes: 'Bear', color_identity: 'G', oracle_text: '' }));
  const p = deckProfile({ id: 2, name: 'Simic Counters', format: 'modern' }, cards);
  assert.ok(p.themes.some((t) => t.id === 'counters'));
  const green = card('Hardened Scales', { type_line: 'Enchantment', subtypes: '', color_identity: 'G', oracle_text: 'If one or more +1/+1 counters would be put on a creature you control, that many plus one are put on it instead.' });
  const red = { ...green, name: 'Red Scales', color_identity: 'R' };
  assert.ok(scoreCard(green, p));
  assert.equal(scoreCard(red, p), null);
});

test('mana rocks alone do not make an artifacts deck', () => {
  const cards = [];
  for (let i = 0; i < 12; i++) cards.push(card(`Signet ${i}`, { type_line: 'Artifact', subtypes: '', color_identity: '', oracle_text: '{1}, {T}: Add {R}.' }));
  for (let i = 0; i < 20; i++) cards.push(card(`Spell ${i}`, { type_line: 'Sorcery', subtypes: '', oracle_text: 'Draw a card.' }));
  const p = deckProfile({ id: 3, name: 'Rocks', format: 'legacy' }, cards);
  assert.ok(!p.themes.some((t) => t.id === 'artifacts'));
});

test('matchNewCards groups fits per card, best first, and caps each deck', () => {
  const p = goblinDeck();
  const news = [card('Goblin A', { keywords: 'Haste' }), card('Goblin B'), card('Not It', { type_line: 'Sorcery', subtypes: '', oracle_text: 'Draw two cards.' })];
  const out = matchNewCards(news, [p], { perDeck: 1 });
  assert.equal(out.length, 1);
  assert.equal(out[0].card.name, 'Goblin A');
  assert.equal(out[0].fits[0].deck_name, 'Krenko Goblins');
});

test('fitSummary without a tribe', () => {
  assert.equal(fitSummary([{ kind: 'theme', label: 'tokens' }, { kind: 'role', label: 'ramp' }], { name: 'Deck' }), 'Tokens, ramp: fits Deck');
});

test('lands and sideboard splashes do not widen a deck\'s colors; Treasure makers are not a tokens deck', () => {
  const cards = [card('Raugrin Triome', { type_line: 'Land — Island Mountain Plains', subtypes: 'Island, Mountain, Plains', color_identity: 'R, U, W' })];
  for (let i = 0; i < 10; i++) cards.push(card(`Treasure ${i}`, { type_line: 'Sorcery', subtypes: '', color_identity: 'R', oracle_text: 'Create a Treasure token.' }));
  for (let i = 0; i < 10; i++) cards.push(card(`Blue ${i}`, { type_line: 'Instant', subtypes: '', color_identity: 'U', oracle_text: 'Draw a card.' }));
  cards.push(card('Side Green', { board_type: 'sideboard', type_line: 'Instant', subtypes: '', color_identity: 'G' }));
  const p = deckProfile({ id: 5, name: 'Izzet', format: 'modern' }, cards);
  assert.deepEqual(p.colors, ['U', 'R']);
  assert.ok(!p.themes.some((t) => t.id === 'tokens'));
});

test('a commander deck with no commander marked falls back to the colors it plays', () => {
  const cards = [];
  for (let i = 0; i < 20; i++) cards.push(card(`Goblin ${i}`));
  const p = deckProfile({ id: 6, name: 'No Commander', format: 'commander' }, cards);
  assert.deepEqual(p.colors, ['R']);
  assert.equal(scoreCard(card('Blue Goblin', { color_identity: 'U' }), p), null);
});
