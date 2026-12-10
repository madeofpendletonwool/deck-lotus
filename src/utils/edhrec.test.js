import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slugify, commanderSlug, parseEdhrecUrl, parseCommanderPage, parseAverageDeck, parseTopCommanders, parseCardPage } from './edhrec.js';

test('slugify matches EDHREC page names', () => {
  assert.equal(slugify('Kinnan, Bonder Prodigy'), 'kinnan-bonder-prodigy');
  assert.equal(slugify("Y'shtola, Night's Blessed"), 'yshtola-nights-blessed');
  assert.equal(slugify('Atraxa, Praetors’ Voice'), 'atraxa-praetors-voice');
  assert.equal(slugify('Esika, God of the Tree // The Prismatic Bridge'), 'esika-god-of-the-tree');
  assert.equal(slugify('Jötun Grunt'), 'jotun-grunt');
});

test('partners share one page, alphabetical', () => {
  assert.equal(commanderSlug(['Tymna the Weaver', "Kraum, Ludevic's Opus"]), 'kraum-ludevics-opus-tymna-the-weaver');
  assert.equal(commanderSlug('Kinnan, Bonder Prodigy'), 'kinnan-bonder-prodigy');
});

test('parseEdhrecUrl reads commander and average deck links', () => {
  assert.deepEqual(parseEdhrecUrl('https://edhrec.com/commanders/kinnan-bonder-prodigy'), { kind: 'commander', slug: 'kinnan-bonder-prodigy' });
  assert.deepEqual(parseEdhrecUrl('https://edhrec.com/average-decks/kinnan-bonder-prodigy/budget'), { kind: 'average', slug: 'kinnan-bonder-prodigy' });
  assert.deepEqual(parseEdhrecUrl('https://json.edhrec.com/pages/average-decks/kinnan-bonder-prodigy.json'), { kind: 'average', slug: 'kinnan-bonder-prodigy' });
  assert.equal(parseEdhrecUrl('https://moxfield.com/decks/abc'), null);
});

test('parseCommanderPage keeps the first list a card appears in, new cards last', () => {
  const page = {
    container: {
      json_dict: {
        card: { name: 'Kinnan, Bonder Prodigy', color_identity: ['G', 'U'], num_decks: 100 },
        cardlists: [
          { header: 'New Cards', tag: 'newcards', cardviews: [{ name: 'Fresh', num_decks: 1, potential_decks: 100, synergy: 0.01 }, { name: 'Llanowar Elves', num_decks: 1, potential_decks: 1 }] },
          { header: 'Top Cards', tag: 'topcards', cardviews: [{ name: 'Llanowar Elves', num_decks: 90, potential_decks: 100, synergy: 0.6 }] },
          { header: 'Creatures', tag: 'creatures', cardviews: [{ name: 'Llanowar Elves', num_decks: 90, potential_decks: 100 }, { name: 'Birds of Paradise', num_decks: 50, potential_decks: 100, synergy: -0.1 }] },
        ],
      },
    },
  };
  const parsed = parseCommanderPage(page);
  assert.equal(parsed.commander, 'Kinnan, Bonder Prodigy');
  assert.deepEqual(parsed.cards.map((c) => c.name), ['Llanowar Elves', 'Birds of Paradise', 'Fresh']);
  assert.equal(parsed.cards[0].list, 'Top Cards');
  assert.equal(parsed.cards[0].inclusion, 0.9);
  assert.equal(parsed.cards[1].synergy, -0.1);
});

test('parseAverageDeck lists the commander first, then every card', () => {
  const avg = { deck: { commander_v2: [['Kinnan, Bonder Prodigy', 1]], cards: { Land: [['Island', 5], ['Forest', 4]], Artifact: [['Sol Ring', 1]] } } };
  const { commanders, entries } = parseAverageDeck(avg);
  assert.deepEqual(commanders, ['Kinnan, Bonder Prodigy']);
  assert.deepEqual(entries[0], { name: 'Kinnan, Bonder Prodigy', quantity: 1, isCommander: true });
  assert.equal(entries.reduce((s, e) => s + e.quantity, 0), 11);
});

test('parseTopCommanders uses the sanitized slug', () => {
  const top = { container: { json_dict: { cardlists: [{ cardviews: [{ name: 'Frodo, Adventurous Hobbit // Sam, Loyal Attendant', sanitized: 'frodo-adventurous-hobbit-sam-loyal-attendant', num_decks: 5, rank: 1 }] }] } } };
  assert.deepEqual(parseTopCommanders(top), [{ name: 'Frodo, Adventurous Hobbit // Sam, Loyal Attendant', slug: 'frodo-adventurous-hobbit-sam-loyal-attendant', decks: 5, rank: 1 }]);
});

test('parseCardPage reads similar cards, commanders and what the card is played with', () => {
  // Trimmed from json.edhrec.com/pages/cards/sol-ring.json (2026-12-06)
  const page = {
    similar: ['Mana Vault', 'Grim Monolith'],
    container: { json_dict: {
      card: { name: 'Sol Ring', num_decks: 8978336, potential_decks: 10777823, salt: 1.59 },
      cardlists: [
        { header: 'Top Commanders', tag: 'topcommanders', cardviews: [{ name: 'Whtz, the Bibliophile', num_decks: 6002, potential_decks: 8319 }] },
        { header: 'New Cards', tag: 'newcards', cardviews: [{ name: 'One, Borg Evolved', lift: 1.11, num_decks: 7729, potential_decks: 128068 }] },
        { header: 'Top Cards', tag: 'topcards', cardviews: [{ name: 'Swords to Plowshares', lift: 1.07, num_decks: 2763135, potential_decks: 4217870 }] },
        { header: 'Creatures', tag: 'creatures', cardviews: [{ name: 'Birds of Paradise', lift: 1.09, num_decks: 1225525, potential_decks: 3910797 }, { name: 'Swords to Plowshares', lift: 9, num_decks: 1, potential_decks: 1 }] },
      ],
    } },
  };
  const card = parseCardPage(page);
  assert.equal(card.name, 'Sol Ring');
  assert.ok(Math.abs(card.inclusion - 0.833) < 0.001);
  assert.deepEqual(card.similar, ['Mana Vault', 'Grim Monolith']);
  assert.deepEqual(card.commanders.map((c) => c.name), ['Whtz, the Bibliophile']);
  // New cards are left out, a card's first listing wins, highest lift first
  assert.deepEqual(card.playedWith.map((c) => c.name), ['Birds of Paradise', 'Swords to Plowshares']);
  assert.equal(card.playedWith[1].list, 'Top Cards');
  assert.deepEqual(parseCardPage({}).playedWith, []);
});
