import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromPhaseFormat, phaseCardName, phaseDecklist, phaseDeckNames, phaseFormat, toPhaseDeck, toPhaseFeed } from './phaseDeck.js';

const card = (name, quantity, extra = {}) => ({ name, quantity, board_type: 'mainboard', is_commander: 0, color_identity: '[]', ...extra });

test('two-faced and split cards go by their front name', () => {
  assert.equal(phaseCardName('Fire // Ice'), 'Fire');
  assert.equal(phaseCardName('Delver of Secrets // Insectile Aberration'), 'Delver of Secrets');
  assert.equal(phaseCardName("Lim-Dûl's Vault"), "Lim-Dûl's Vault");
});

test('commanders are separate, the maybeboard is dropped, printings are merged', () => {
  const deck = toPhaseDeck({
    name: 'Niv',
    cards: [
      card('Niv-Mizzet, Parun', 1, { is_commander: 1, color_identity: '["U","R"]' }),
      card('Island', 10, { color_identity: '["U"]' }),
      card('Island', 5, { color_identity: '["U"]' }),
      card('Pyroblast', 1, { board_type: 'sideboard' }),
      card('Opt', 1, { board_type: 'maybeboard' }),
    ],
  });
  assert.deepEqual(deck, {
    name: 'Niv',
    colors: ['U', 'R'],
    main: [{ count: 15, name: 'Island' }],
    sideboard: [{ count: 1, name: 'Pyroblast' }],
    commander: ['Niv-Mizzet, Parun'],
  });
});

test('without a commander, colors come from the main deck and older rows use is_sideboard', () => {
  const deck = toPhaseDeck({ name: '', cards: [
    { name: 'Lightning Helix', quantity: 4, color_identity: 'R,W' },
    { name: 'Counterspell', quantity: 2, is_sideboard: 1, color_identity: 'U' },
  ] });
  assert.equal(deck.name, 'Untitled deck');
  assert.deepEqual(deck.colors, ['W', 'R']);
  assert.equal('commander' in deck, false);
  assert.deepEqual(deck.sideboard, [{ count: 2, name: 'Counterspell' }]);
});

test('a feed has the fields Phase insists on', () => {
  const feed = toPhaseFeed({ id: 'x', name: 'Mine', updated: '2026-12-24T00:00:00Z', decks: [] });
  assert.equal(feed.version, 1798070400);
  assert.equal(feed.updated, '2026-12-24T00:00:00.000Z');
  assert.equal('format' in feed, false);
});

test('deck names are unique, and never one of the deck\'s own cards', () => {
  const names = phaseDeckNames([
    { id: 1, name: 'Burn', cards: [] },
    { id: 2, name: 'Burn', cards: [] },
    { id: 3, name: 'Burn (2)', cards: [] },
    { id: 4, name: 'Delver of Secrets', cards: [card('Delver of Secrets // Insectile Aberration', 4)] },
    { id: 5, name: 'Sol Ring', cards: [card('Sol Ring', 1), card('Golos, Tireless Pilgrim', 1, { is_commander: 1 })] },
    { id: 6, name: '', cards: [] },
  ]);
  assert.deepEqual([...names.values()], ['Burn', 'Burn (3)', 'Burn (2)', 'Delver of Secrets deck', 'Sol Ring', 'Untitled deck']);
});

test('formats go by Phase\'s names, and ones it lacks have none', () => {
  assert.equal(phaseFormat('commander'), 'commander');
  assert.equal(phaseFormat('brawl'), 'historicbrawl');
  assert.equal(phaseFormat('standardbrawl'), 'brawl');
  for (const none of ['canlander', 'cube', 'constructor', '', null]) assert.equal(phaseFormat(none), null);
});

test('formats keep their meaning on the way to Phase and back', () => {
  for (const id of ['commander', 'duel', 'brawl', 'standardbrawl', 'modern']) assert.equal(fromPhaseFormat(phaseFormat(id), id), id);
  assert.equal(fromPhaseFormat('Brawl', 'commander'), 'standardbrawl');
  assert.equal(fromPhaseFormat('Commander', 'modern'), 'commander');
  assert.equal(fromPhaseFormat('Horde', 'modern'), 'horde');
  assert.equal(fromPhaseFormat('', 'modern'), 'modern');
});

test('a decklist names its sections', () => {
  const list = phaseDecklist({ commander: ['Krenko, Mob Boss'], main: [{ count: 99, name: 'Mountain' }], sideboard: [{ count: 1, name: 'Pyroblast' }] });
  assert.equal(list, 'Commander\n1 Krenko, Mob Boss\n\nDeck\n99 Mountain\n\nSideboard\n1 Pyroblast');
  assert.equal(phaseDecklist({ main: [{ count: 60, name: 'Island' }], sideboard: [] }), 'Deck\n60 Island');
});
