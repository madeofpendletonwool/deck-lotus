import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateBracket, classifyCard, classifyCombo, hasBrackets, parseBracket, effectiveBracket, bracketLabel,
  keySet, deckFingerprint, fingerprint, compareBrackets, GAME_CHANGERS, SPELLBOOK_TAGS, moveUp,
} from './brackets.js';

const card = (name, over = {}) => ({ name, quantity: 1, is_commander: 0, oracle_text: '', type_line: 'Sorcery', cmc: 3, ...over });
const basics = (n) => Array.from({ length: n }, (_, i) => card(`Filler ${i}`, { type_line: 'Creature' }));
const combo = (cards, over = {}) => ({ id: cards.join('-'), cards, templates: [], produces: ['Infinite mana'], tag: 'P', ...over });

test('only Commander decks get a bracket', () => {
  assert.equal(hasBrackets('commander'), true);
  for (const f of ['brawl', 'oathbreaker', 'paupercommander', 'duel', 'modern', 'cube', '', null]) assert.equal(hasBrackets(f), false, f);
});

test('hand-picked brackets: 1 to 5 only, and they win over the suggestion', () => {
  assert.equal(parseBracket('5'), 5);
  assert.equal(parseBracket(0), null);
  assert.equal(parseBracket(6), null);
  assert.equal(parseBracket(2.5), null);
  assert.equal(parseBracket(''), null);
  assert.equal(effectiveBracket({ chosen: 5, suggested: 4 }), 5);
  assert.equal(effectiveBracket({ chosen: null, suggested: 3 }), 3);
  assert.equal(effectiveBracket({}), null);
  assert.equal(bracketLabel(3), 'Bracket 3 · Upgraded');
  assert.equal(bracketLabel(5, { short: true }), '5 · cEDH');
});

test('the built-in Game Changers list is the 53 cards of the February 2026 update', () => {
  assert.equal(GAME_CHANGERS.length, 53);
  assert.ok(GAME_CHANGERS.includes('Farewell'));
  assert.ok(GAME_CHANGERS.includes('Biorhythm'));
  // Taken off in October 2025
  for (const gone of ['Food Chain', 'Deflecting Swat', 'Kinnan, Bonder Prodigy', 'Expropriate']) assert.ok(!GAME_CHANGERS.includes(gone), gone);
});

test('a deck with nothing on the lists is Bracket 2, never 1', () => {
  const r = estimateBracket({ cards: basics(99) });
  assert.equal(r.suggested, 2);
  assert.deepEqual(r.reasons, []);
  assert.match(r.moveDown.join(' '), /Bracket 1/);
  assert.equal(r.moveUp.length, 3);
});

test('Game Changers: one to three is Bracket 3, four or more is Bracket 4', () => {
  const three = estimateBracket({ cards: [...basics(10), card('Rhystic Study'), card('Demonic Tutor'), card('Cyclonic Rift')] });
  assert.equal(three.suggested, 3);
  assert.equal(three.counts.gameChangers, 3);
  assert.equal(three.reasons[0].title, '3 Game Changers: Cyclonic Rift, Demonic Tutor, Rhystic Study');
  assert.match(three.moveDown[0], /Cut the Game Changers/);

  const four = estimateBracket({ cards: [...basics(10), card('Rhystic Study'), card('Demonic Tutor'), card('Cyclonic Rift'), card('Mana Vault')] });
  assert.equal(four.suggested, 4);
  assert.match(four.moveDown[0], /Cut 1 Game Changer to get down to three/);
});

test('a card counts once however many rows it has', () => {
  const r = estimateBracket({ cards: [card('Rhystic Study'), card('Rhystic Study', { quantity: 2 })] });
  assert.equal(r.counts.gameChangers, 1);
});

test('double-faced Game Changers match by either name', () => {
  const tags = { gameChanger: keySet(["Tergrid, God of Fright // Tergrid's Lantern"]) };
  assert.equal(classifyCard(card('Tergrid, God of Fright'), tags).gameChanger, true);
  assert.equal(classifyCard(card("Tergrid, God of Fright // Tergrid's Lantern")).gameChanger, true);
});

test('synced tags replace the built-in lists', () => {
  const tags = { gameChanger: keySet(['Sol Ring']), massLandDenial: keySet([]), extraTurn: keySet([]), tutor: keySet([]) };
  const c = classifyCard(card('Sol Ring'), tags);
  assert.equal(c.gameChanger, true);
  assert.equal(classifyCard(card('Rhystic Study'), tags).gameChanger, false);
  assert.equal(classifyCard(card('Armageddon'), tags).massLandDenial, false);
});

test('mass land denial is Bracket 4, from the list or the rules text', () => {
  const r = estimateBracket({ cards: [...basics(5), card('Armageddon')] });
  assert.equal(r.suggested, 4);
  assert.equal(r.reasons[0].id, 'mass-land-denial');
  assert.deepEqual(r.reasons[0].cards, ['Armageddon']);
  const textOnly = classifyCard(card('Brand New Wrath', { oracle_text: 'Destroy all lands. Draw a card.' }));
  assert.equal(textOnly.massLandDenial, true);
  assert.equal(classifyCard(card('Cultivate', { oracle_text: 'Search your library for up to two basic land cards' })).massLandDenial, false);
});

test('extra turns: a couple is Bracket 2, three or a loop is Bracket 4', () => {
  const two = estimateBracket({ cards: [...basics(5), card('Time Warp'), card('Temporal Manipulation')] });
  assert.equal(two.suggested, 2);
  assert.equal(two.reasons[0].bracket, 2);
  assert.match(two.moveDown[0], /Cut the extra-turn cards/);

  const three = estimateBracket({ cards: [...basics(5), card('Time Warp'), card('Temporal Manipulation'), card('Nexus of Fate')] });
  assert.equal(three.suggested, 4);
  assert.match(three.reasons[0].title, /3 extra-turn cards, enough to chain/);

  const looped = estimateBracket({
    cards: [card('Time Warp'), card('Mizzix’s Mastery')],
    combos: [combo(['Time Warp', 'Some Engine', 'Other Engine'], { produces: ['Infinite turns'] })],
  });
  assert.equal(looped.suggested, 4);
  assert.equal(looped.reasons[0].combos.length, 1);
});

test('extra-turn text is read when there are no tags', () => {
  assert.equal(classifyCard(card('New Turn Spell', { oracle_text: 'Take an extra turn after this one.' })).extraTurn, true);
});

test('two-card infinite combos: late is Bracket 3, early is Bracket 4', () => {
  const late = estimateBracket({ cards: basics(5), combos: [combo(['Dramatic Reversal', 'Isochron Scepter'], { tag: 'P' })] });
  assert.equal(late.suggested, 3);
  assert.equal(late.reasons[0].title, '2-card combo: Dramatic Reversal + Isochron Scepter');

  const early = estimateBracket({ cards: basics(5), combos: [combo(["Thassa's Oracle", 'Demonic Consultation'], { tag: 'R', produces: ['Win the game'] })] });
  assert.equal(early.suggested, 4);
  assert.equal(early.reasons[0].id, 'early-combos');
  assert.match(early.moveDown[0], /Break up the early combo/);
});

test('three-card combos and finite combos do not move the bracket', () => {
  const r = estimateBracket({
    cards: basics(5),
    combos: [
      combo(['A', 'B', 'C'], { tag: 'R' }),
      combo(['D', 'E'], { produces: ['Draw a card', 'Gain 2 life'] }),
    ],
  });
  assert.equal(r.suggested, 2);
  assert.equal(r.notes.find((n) => n.id === 'bigger-combos').combos.length, 1);
});

test('a combo with the commander counts the commander as free', () => {
  const c = classifyCombo({ cards: ['Kinnan, Bonder Prodigy', 'Basalt Monolith', 'Other'], templates: [], produces: ['Infinite mana'], commanderPieces: 1 });
  assert.equal(c.twoCard, true);
  const t = classifyCombo({ cards: ['A'], templates: ['Sac outlet', 'Another'], produces: ['Infinite mana'] });
  assert.equal(t.twoCard, false);
});

test("Commander Spellbook's per-deck classification wins over the local guess", () => {
  const remote = { definitelyTwoCard: true, arguablyTwoCard: true, speed: 5, relevant: true, borderlineRelevant: true, extraTurn: false };
  const c = classifyCombo({ cards: ['A', 'B', 'C'], templates: [], produces: ['Infinite mana'], tag: 'P', remote });
  assert.deepEqual([c.twoCard, c.infinite, c.early], [true, true, true]);
  const slow = classifyCombo({ cards: ['A', 'B'], templates: [], produces: ['Infinite mana'], tag: 'R', remote: { ...remote, speed: 3 } });
  assert.equal(slow.early, false);
  // Bloodchief Ascension + Mindcrank: two cards, but the Ascension needs counters first, so
  // Spellbook doesn't call it definitely two-card; still a 2-card combo, just not an early one
  const setup = classifyCombo({ cards: ['Bloodchief Ascension', 'Mindcrank'], templates: [], produces: ['Infinite mill'], tag: 'S', remote: { ...remote, definitelyTwoCard: false, speed: 4 } });
  assert.deepEqual([setup.twoCard, setup.infinite, setup.early], [true, true, false]);
});

test('remote card flags add to the local ones', () => {
  const remote = { tag: 'R', cards: { gameChanger: keySet([]), massLandDenial: keySet(['Weird New Card']), extraTurn: keySet([]) } };
  const r = estimateBracket({ cards: [card('Weird New Card')], remote });
  assert.equal(r.suggested, 4);
  assert.deepEqual(r.spellbook, { tag: 'R', ...SPELLBOOK_TAGS.R });
});

test('lots of tutors and fast mana make a late combo count as early', () => {
  const tutors = ['Demonic Tutor', 'Vampiric Tutor', 'Imperial Seal', 'Mystical Tutor', 'Enlightened Tutor'];
  const fast = ['Chrome Mox', 'Mox Diamond', 'Lotus Petal'];
  const tags = { tutor: keySet(tutors) };
  const r = estimateBracket({
    cards: [...tutors.map((n) => card(n)), ...fast.map((n) => card(n))],
    combos: [combo(['Dramatic Reversal', 'Isochron Scepter'], { tag: 'P' })],
    tags,
  });
  assert.equal(r.counts.tutors, 5);
  assert.equal(r.counts.fastMana, 3);
  const early = r.reasons.find((x) => x.id === 'early-combos');
  assert.ok(early);
  assert.match(early.detail, /5 tutors and 3 fast mana/);
  assert.equal(r.reasons.find((x) => x.id === 'two-card-combos'), undefined);
});

test('tutors and fast mana alone are notes, not rules', () => {
  const r = estimateBracket({ cards: [card('Diabolic Tutor', { oracle_text: 'Search your library for a card, put that card into your hand, then shuffle.', cmc: 4 }), card('Dark Ritual'), card('Sol Ring')] });
  assert.equal(r.suggested, 2);
  // Four mana: not a tutor by Spellbook's definition
  assert.equal(r.counts.tutors, 0);
  assert.equal(r.counts.fastMana, 1); // Sol Ring isn't counted
  assert.ok(r.notes.find((n) => n.id === 'fast-mana'));
  assert.equal(classifyCard(card('Gamble', { oracle_text: 'Search your library for a card, put that card into your hand, discard a card at random, then shuffle.', cmc: 1 })).tutor, true);
  assert.equal(classifyCard(card('Rampant Growth', { oracle_text: 'Search your library for a basic land card, put that card onto the battlefield tapped, then shuffle.', cmc: 2 })).tutor, false);
});

test('a cEDH-looking list gets a hint, never a 5', () => {
  const tutors = ['Demonic Tutor', 'Vampiric Tutor', 'Imperial Seal', 'Mystical Tutor', 'Enlightened Tutor'];
  const fast = ['Chrome Mox', 'Mox Diamond', 'Lotus Petal', 'Mana Vault', 'Grim Monolith'];
  const r = estimateBracket({
    cards: [...tutors, ...fast].map((n) => card(n)),
    combos: [combo(["Thassa's Oracle", 'Demonic Consultation'], { tag: 'R', produces: ['Win the game'] })],
    tags: { tutor: keySet(tutors) },
  });
  assert.equal(r.suggested, 4);
  assert.equal(r.cedhHint, true);
  assert.match(r.moveUp[0], /cEDH/);
});

test('reasons are listed highest bracket first', () => {
  const r = estimateBracket({ cards: [card('Rhystic Study'), card('Armageddon'), card('Time Warp')] });
  assert.deepEqual(r.reasons.map((x) => x.bracket), [4, 3, 2]);
  assert.equal(r.moveDown.length, 1); // Only the mass land denial holds it at 4
});

test('moving up from 3 names the next Game Changer and extra-turn counts', () => {
  const up = moveUp(3, { gameChangers: 2, extraTurns: 1, twoCardCombos: 0 });
  assert.match(up[0], /4th Game Changer \(it has 2\)/);
  assert.match(up[2], /3rd extra-turn card/);
});

test('deck fingerprints change with the list, not with row order', () => {
  const a = [card('A'), card('B', { quantity: 2 }), card('C', { is_commander: 1 })];
  assert.equal(deckFingerprint(a), deckFingerprint([...a].reverse()));
  assert.notEqual(deckFingerprint(a), deckFingerprint([card('A'), card('B'), card('C', { is_commander: 1 })]));
  assert.notEqual(deckFingerprint(a), deckFingerprint([card('A'), card('B', { quantity: 2 }), card('C')]));
  assert.equal(fingerprint('x').length, 8);
});

test('sorting by bracket puts decks without one last', () => {
  const decks = [{ id: 1, bracket: null }, { id: 2, bracket: { chosen: null, suggested: 3 } }, { id: 3, bracket: { chosen: 5, suggested: 4 } }, { id: 4, bracket: { suggested: 2 } }];
  const desc = [...decks].sort((a, b) => compareBrackets(a.bracket, b.bracket, 'desc')).map((d) => d.id);
  const asc = [...decks].sort((a, b) => compareBrackets(a.bracket, b.bracket, 'asc')).map((d) => d.id);
  assert.deepEqual(desc, [3, 2, 4, 1]);
  assert.deepEqual(asc, [4, 2, 3, 1]);
});

test('banned cards are a note, not a bracket', () => {
  const r = estimateBracket({ cards: [card('Mana Crypt', { legalities: JSON.stringify({ commander: 'Banned', vintage: 'Restricted' }) }), card('Island', { legalities: { commander: 'Legal' } })] });
  assert.equal(r.suggested, 2);
  const note = r.notes.find((n) => n.id === 'banned');
  assert.deepEqual(note.cards, ['Mana Crypt']);
  assert.equal(r.counts.fastMana, 1);
});
