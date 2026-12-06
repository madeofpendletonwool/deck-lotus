import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deckHealth, analyzeDeck, summarizeAnalysis, COMMANDER_ROLE_CHECKS } from './deckHealth.js';

const land = (name, n, type = 'Basic Land — Forest', text = '({T}: Add {G}.)') => ({ name, type_line: type, oracle_text: text, mana_cost: '', cmc: 0, quantity: n, board_type: 'mainboard' });
const card = (name, cost, cmc, type, text, n = 1, extra = {}) => ({ name, mana_cost: cost, cmc, type_line: type, oracle_text: text, quantity: n, board_type: 'mainboard', color_identity: 'G', edhrec_rank: 2000, ...extra });

const ramp = (i) => card(`Ramp ${i}`, '{1}{G}', 2, 'Sorcery', 'Search your library for a basic land card, put it onto the battlefield tapped, then shuffle.');
const draw = (i) => card(`Draw ${i}`, '{2}{G}', 3, 'Sorcery', 'Draw two cards.');
const kill = (i) => card(`Kill ${i}`, '{1}{G}', 2, 'Instant', 'Destroy target artifact or enchantment.');
const wipe = (i) => card(`Wipe ${i}`, '{4}{G}', 5, 'Sorcery', 'Destroy all creatures with flying.');
const bear = (n) => card('Grizzly Bears', '{1}{G}', 2, 'Creature — Bear', '', n);
const commander = { ...card('Omnath, Locus of Mana', '{2}{G}', 3, 'Legendary Creature — Elemental', 'Green mana doesn\'t empty from your mana pool.'), is_commander: 1 };

/** A mono-green Commander deck with the given role counts, filled with bears to 99. */
function build({ ramps = 10, draws = 12, kills = 10, wipes = 2, lands = 37 } = {}) {
  const cards = [commander, land('Forest', lands)];
  for (let i = 0; i < ramps; i++) cards.push(ramp(i));
  for (let i = 0; i < draws; i++) cards.push(draw(i));
  for (let i = 0; i < kills; i++) cards.push(kill(i));
  for (let i = 0; i < wipes; i++) cards.push(wipe(i));
  cards.push(bear(99 - lands - ramps - draws - kills - wipes));
  return cards;
}

test('commander role targets come from cited sources', () => {
  const byId = Object.fromEntries(COMMANDER_ROLE_CHECKS.map((c) => [c.id, c]));
  // Command Zone #658 and EDHREC's upgrade guide
  assert.equal(byId.ramp.bands.adequate, 10);
  assert.equal(byId.ramp.bands.caution, 7);
  assert.equal(byId.draw.bands.adequate, 12);
  assert.equal(byId.removal.bands.adequate, 10);
  assert.equal(byId.sweeper.bands.adequate, 2);
  assert.equal(byId['graveyard-hate'].bands.adequate, 1);
  for (const c of COMMANDER_ROLE_CHECKS) assert.ok(c.source?.label, c.id);
  assert.match(byId.ramp.source.label, /Command Zone/);
  assert.match(byId.ramp.source.label, /EDHREC/);
});

test('a deck at the template is Adequate on the cited roles, one short of them is not', () => {
  const good = deckHealth(build(), { commander: true, fullSize: 99 });
  const get = (r, id) => r.checks.find((c) => c.id === id);
  for (const id of ['ramp', 'draw', 'removal', 'sweeper']) assert.equal(get(good, id).rating, 'adequate', id);
  assert.equal(get(good, 'ramp').cards.length, 10);
  assert.equal(get(good, 'ramp').find, 'ramp');

  const poor = deckHealth(build({ ramps: 3, draws: 4, kills: 2, wipes: 0 }), { commander: true, fullSize: 99 });
  assert.equal(get(poor, 'ramp').rating, 'weakness');
  assert.equal(get(poor, 'sweeper').rating, 'weakness');
  assert.ok(poor.score < good.score);
});

test('counterspells are only checked in blue decks', () => {
  const r = deckHealth(build(), { commander: true, fullSize: 99, colors: ['G'] });
  assert.equal(r.checks.find((c) => c.id === 'counter').applies, false);
  const blue = deckHealth(build(), { commander: true, fullSize: 99, colors: ['G', 'U'] });
  assert.equal(blue.checks.find((c) => c.id === 'counter').applies, true);
});

test('unfinished decks are judged on pace', () => {
  // 40 of 99 cards with 4 ramp: 10 × 40/99 ≈ 4 is the scaled target
  const cards = [commander, land('Forest', 15), ...[0, 1, 2, 3].map(ramp), ...[0, 1, 2, 3, 4].map(draw), ...[0, 1, 2, 3].map(kill), wipe(0), bear(11)];
  const r = deckHealth(cards, { commander: true, fullSize: 99 });
  assert.equal(r.stats.unfinished, true);
  const rampCheck = r.checks.find((c) => c.id === 'ramp');
  assert.ok(Math.abs(rampCheck.targetValue - 4.04) < 0.01);
  assert.equal(rampCheck.rating, 'caution'); // 4 cards, just under 4.04
  assert.match(rampCheck.note, /unfinished deck \(40 of 99/);
});

test('60-card decks get the reduced checks', () => {
  const cards = [land('Forest', 22), card('Llanowar Elves', '{G}', 1, 'Creature — Elf Druid', '{T}: Add {G}.', 4), bear(26),
    card('Beast Within', '{2}{G}', 3, 'Instant', 'Destroy target permanent.', 4), card('Harmonize', '{2}{G}{G}', 4, 'Sorcery', 'Draw three cards.', 4)];
  const r = deckHealth(cards, { commander: false, fullSize: 60 });
  const ids = r.checks.map((c) => c.id);
  assert.deepEqual(ids, ['interaction', 'threat', 'draw', 'curve', 'synergy']);
  assert.equal(r.checks.find((c) => c.id === 'interaction').value, 4);
  assert.equal(r.checks.find((c) => c.id === 'threat').value, 30);
});

test('analyzeDeck: global = ½ power + ¼ mana base + ¼ health, with every part explained', () => {
  const r = analyzeDeck({ name: 'Omnath', format: 'commander' }, build(), { trials: 1000 });
  assert.equal(r.applicable, true);
  const { power, manabase, health } = r;
  const expected = Math.round(power.score * 0.5 + manabase.score * 0.25 + health.score * 0.25);
  assert.ok(Math.abs(r.global.score - expected) <= 1, `${r.global.score} vs ${expected}`);
  assert.equal(r.global.formula, '½ power + ¼ mana base + ¼ deck health');
  assert.ok(power.components.every((c) => c.note && c.display != null));
  assert.equal(r.cards.length, build().length);
  const s = summarizeAnalysis(r);
  assert.deepEqual(Object.keys(s), ['global', 'power', 'powerTier', 'manabase', 'health', 'unfinished']);
});

test('analyzeDeck: 60-card decks have no power score and split global evenly', () => {
  const cards = [land('Forest', 24), bear(36)];
  const r = analyzeDeck({ name: 'Bears', format: 'modern' }, cards, {});
  assert.equal(r.power.applicable, false);
  assert.equal(r.global.score, Math.round(r.manabase.score * 0.5 + r.health.score * 0.5));
});

test('analyzeDeck: cubes and empty decks are not scored', () => {
  assert.equal(analyzeDeck({ format: 'cube' }, build(), {}).applicable, false);
  assert.equal(analyzeDeck({ format: 'commander' }, [], {}).applicable, false);
});

test('analyzeDeck is deterministic', () => {
  const a = analyzeDeck({ name: 'Omnath', format: 'commander' }, build(), { trials: 1000 });
  const b = analyzeDeck({ name: 'Omnath', format: 'commander' }, build(), { trials: 1000 });
  assert.deepEqual(summarizeAnalysis(a), summarizeAnalysis(b));
});
